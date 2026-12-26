// The same listener as a library that Node loads (`process.dlopen`). Node-API is a C interface, so
// this needs no package: the two functions it uses are looked up in the running program, whatever
// its file is called (a single executable is not called node.exe).

mod listen;

use std::{
    ffi::{c_char, c_void, CStr},
    mem, ptr, thread,
};

type Value = *mut c_void;
type CreateUint32 = unsafe extern "C" fn(env: Value, value: u32, result: *mut Value) -> i32;
type SetNamedProperty =
    unsafe extern "C" fn(env: Value, object: Value, name: *const c_char, value: Value) -> i32;

#[cfg(windows)]
unsafe fn host(name: &CStr) -> *mut c_void {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    GetProcAddress(GetModuleHandleW(ptr::null()), name.as_ptr())
}

#[cfg(unix)]
unsafe fn host(name: &CStr) -> *mut c_void {
    extern "C" {
        fn dlopen(file: *const c_char, mode: i32) -> *mut c_void;
        fn dlsym(module: *mut c_void, name: *const c_char) -> *mut c_void;
    }
    const RTLD_LAZY: i32 = 1;
    dlsym(dlopen(ptr::null(), RTLD_LAZY), name.as_ptr())
}

/// Node calls this once when it loads the library. Sets `port`; without it the load had failed.
///
/// # Safety
/// Only Node may call it, with its own environment and exports object.
#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(env: Value, exports: Value) -> Value {
    let create = host(c"napi_create_uint32");
    let set = host(c"napi_set_named_property");
    let Ok((listener, port)) = listen::bind() else {
        return exports;
    };
    if create.is_null() || set.is_null() {
        return exports;
    }
    let create: CreateUint32 = mem::transmute(create);
    let set: SetNamedProperty = mem::transmute(set);
    thread::spawn(|| listen::serve(listener, |_| "ok".into()));
    let mut value = ptr::null_mut();
    if create(env, port.into(), &mut value) == 0 {
        set(env, exports, c"port".as_ptr(), value);
    }
    exports
}
