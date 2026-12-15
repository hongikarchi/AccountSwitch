use serde_json::{json, Value};
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    process, thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[link(name = "kernel32")]
extern "system" {
    fn GetNamedPipeServerProcessId(handle: *mut std::ffi::c_void, pid: *mut u32) -> i32;
    fn WaitNamedPipeW(name: *const u16, ms: u32) -> i32;
}
const MAX_REQUEST: usize = 8 * 1024 * 1024;
const MAX_REPLY: usize = 64 * 1024 * 1024;
type Reply = Result<Value, String>;
fn name(app: &str, pid: u32) -> String {
    format!("AccountSwitch-control-{app}-{pid}")
}
fn local(pipe: &str) -> String {
    format!(r"\\.\pipe\{pipe}")
}
fn available(pipe: &str) -> bool {
    let s: Vec<_> = local(pipe).encode_utf16().chain([0]).collect();
    // A busy pipe still names a live instance. Do not consume a connection to list it.
    unsafe {
        WaitNamedPipeW(s.as_ptr(), 1) != 0 || io::Error::last_os_error().raw_os_error() == Some(121)
    }
}
fn discover(dir: &Path, app: &str, wanted: Option<u32>) -> Result<Vec<Value>, String> {
    let mut found = vec![];
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(found),
        Err(e) => return Err(e.to_string()),
    };
    for entry in entries {
        let path = entry.map_err(|e| e.to_string())?.path();
        let Some(pid) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|s| s.strip_prefix(&format!("{app}-")))
            .and_then(|s| s.strip_suffix(".json"))
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        if wanted.is_some_and(|id| id != pid) {
            continue;
        }
        let pipe = name(app, pid);
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        };
        let info: Value =
            serde_json::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(&bytes))
                .map_err(|_| "연결 정보 파일을 읽지 못했습니다.")?;
        if info["pid"] != pid
            || info["program"] != app
            || info["pipe"] != pipe
            || info["version"] != 1
        {
            return Err("연결 정보 또는 버전이 맞지 않습니다.".into());
        }
        if available(&pipe) {
            found.push(info)
        }
    }
    Ok(found)
}
fn connect(pipe: &str, pid: u32) -> Result<File, String> {
    let start = Instant::now();
    loop {
        // SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION. Do not lend credentials to the server.
        match OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(0x110000)
            .open(local(pipe))
        {
            Ok(file) => {
                let mut actual = 0;
                if unsafe { GetNamedPipeServerProcessId(file.as_raw_handle(), &mut actual) } == 0
                    || actual != pid
                {
                    return Err("프로그램 번호가 바뀌었습니다. 창 목록을 다시 확인하세요.".into());
                }
                return Ok(file);
            }
            Err(e)
                if matches!(e.raw_os_error(), Some(231 | 2))
                    && start.elapsed() < Duration::from_secs(120) =>
            {
                thread::sleep(Duration::from_millis(10))
            }
            Err(e) => return Err(format!("연결하지 못했습니다. {e}")),
        }
    }
}
fn exchange(mut pipe: File, body: &[u8]) -> io::Result<Vec<u8>> {
    pipe.write_all(&(body.len() as u32).to_le_bytes())?;
    pipe.write_all(body)?;
    let mut header = [0; 4];
    pipe.read_exact(&mut header)?;
    let size = u32::from_le_bytes(header) as usize;
    if size > MAX_REPLY {
        return Err(io::Error::other("결과가 너무 큽니다. 파일로 출력하세요."));
    }
    let mut bytes = vec![0; size];
    pipe.read_exact(&mut bytes)?;
    Ok(bytes)
}
fn output(dir: &Path, bytes: Vec<u8>) -> Reply {
    let answer: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "응답이 잘못됐습니다. 실행 여부를 확인하세요.")?;
    if answer["ok"] == true && answer["result"].is_string() {
        if bytes.len() > 64 * 1024 {
            let save = || -> io::Result<Value> {
                fs::create_dir_all(dir)?;
                let stamp = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos();
                let path = dir.join(format!("{}-{stamp}.json", process::id()));
                File::create_new(&path)?.write_all(&bytes)?;
                Ok(json!({"ok":true,"file":path}))
            };
            return save().map_err(|e| format!("실행 후 결과 파일을 쓰지 못했습니다. {e}"));
        }
    } else if answer["ok"] != false || !answer["error"].is_string() {
        return Err("응답 형식이 잘못됐습니다. 실행 여부를 확인하세요.".into());
    }
    Ok(answer)
}
fn run() -> Reply {
    let args: Vec<String> = env::args().skip(1).collect();
    let usage = "control list PROGRAM | control run PROGRAM --pid PID --lang python|csharp FILE|-";
    let [verb, app, rest @ ..] = args.as_slice() else {
        return Err(usage.into());
    };
    if !matches!(app.as_str(), "rhino" | "zwcad" | "blender") {
        return Err(usage.into());
    }
    let base = env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA 없음")?;
    let root = Path::new(&base).join(r"AccountSwitch\control");
    let dir = root.join("instances");
    if verb == "list" && rest.is_empty() {
        return Ok(json!({"ok":true,"instances":discover(&dir,app,None)?}));
    }
    let [id, p, flag, lang, path] = rest else {
        return Err(usage.into());
    };
    let pid = p.parse::<u32>().map_err(|_| usage)?;
    if verb != "run"
        || id != "--pid"
        || flag != "--lang"
        || pid == 0
        || !matches!(
            (app.as_str(), lang.as_str()),
            ("rhino", "python" | "csharp") | ("blender", "python") | ("zwcad", "csharp")
        )
    {
        return Err(usage.into());
    }
    if discover(&dir, app, Some(pid))?.is_empty() {
        return Ok(json!({"ok":false,"code":"NO_LISTENER","error":"선택한 창에 연결이 없습니다."}));
    }
    let mut source = String::new();
    let input: Box<dyn Read> = if path == "-" {
        Box::new(io::stdin())
    } else {
        Box::new(File::open(path).map_err(|e| e.to_string())?)
    };
    input
        .take(MAX_REQUEST as u64 + 1)
        .read_to_string(&mut source)
        .map_err(|e| e.to_string())?;
    let body = format!("{}\n{}", lang, source.trim_start_matches('\u{feff}'));
    if body.len() > MAX_REQUEST || source.trim().is_empty() {
        return Err("빈 코드이거나 8MiB를 넘습니다.".into());
    }
    let bytes = exchange(connect(&name(app, pid), pid)?, body.as_bytes()).map_err(|e| {
        format!("응답을 받지 못했습니다. 다시 보내기 전에 실행 여부를 확인하세요. {e}")
    })?;
    output(&root.join("results"), bytes)
}
fn main() {
    let answer = run().unwrap_or_else(|e| json!({"ok":false,"error":e}));
    println!("{answer}");
    if answer["ok"] != true {
        process::exit(1)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replies() {
        let tmp = env::temp_dir().join(format!("control-test-{}", process::id()));
        assert!(output(&tmp, vec![]).is_err());
        let error = json!({"ok":false,"error":"한글 오류"});
        assert_eq!(output(&tmp, error.to_string().into_bytes()).unwrap(), error);
        let large = json!({"ok":true,"result":"가".repeat(70000)}).to_string();
        let reply = output(&tmp, large.as_bytes().to_vec()).unwrap();
        let path = reply["file"].as_str().unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), large);
        fs::remove_file(path).unwrap();
        fs::remove_dir(tmp).unwrap();
    }
}
