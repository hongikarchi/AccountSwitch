//! The built page (`src/ui`), which `build.rs` puts into the program.

/// Every file by its name, such as `assets/index.js`.
const FILES: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/page_files.rs"));

#[derive(Debug, PartialEq)]
pub struct PageFile {
    /// Header lines, each with its end.
    pub headers: String,
    pub content: &'static [u8],
}

/// The file at an address of the page; only the very name that was built finds one.
pub fn page_file(path: &str) -> Option<PageFile> {
    let name = match path.strip_prefix('/')? {
        "" => "index.html",
        name => name,
    };
    let (_, content) = FILES.iter().find(|(file, _)| *file == name)?;
    Some(PageFile {
        headers: headers(name),
        content,
    })
}

fn headers(name: &str) -> String {
    let kind = match name.rsplit_once('.').unwrap_or_default().1 {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    };
    let mut headers = format!("Content-Type: {kind}\r\nX-Content-Type-Options: nosniff\r\n");
    if name.ends_with(".html") {
        headers +=
            "Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; \
                    img-src 'self' data:; frame-ancestors 'none'\r\n";
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_page_may_say_what_it_loads_and_every_file_says_what_it_is() {
        for (name, kind, page) in [
            ("index.html", "text/html; charset=utf-8", true),
            ("assets/a-1.js", "text/javascript; charset=utf-8", false),
            ("assets/a.min.css", "text/css; charset=utf-8", false),
            ("fonts/a.woff2", "font/woff2", false),
            ("fonts/OFL.txt", "application/octet-stream", false),
            ("html", "application/octet-stream", false),
        ] {
            let headers = headers(name);
            assert!(headers.starts_with(&format!("Content-Type: {kind}\r\n")));
            assert!(headers.contains("\r\nX-Content-Type-Options: nosniff\r\n"));
            assert!(headers.ends_with("\r\n") && !headers.contains("\r\n\r\n"));
            assert_eq!(headers.contains("Content-Security-Policy"), page, "{name}");
        }
    }

    #[test]
    fn a_file_has_one_address() {
        // None without a built page; tests/server-routes.test.mjs asks for them in every run.
        for (name, content) in FILES {
            let found = page_file(&format!("/{name}")).unwrap();
            assert_eq!(found.content, *content);
        }
        assert_eq!(page_file("/"), page_file("/index.html"));
        for path in [
            "",
            "index.html",
            "//index.html",
            "/assets",
            "/../Cargo.toml",
        ] {
            assert_eq!(page_file(path), None, "{path}");
        }
    }
}
