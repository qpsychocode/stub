// Run from the old signed bundle. Both directories are on the same volume.
// renamex_np(RENAME_SWAP) never leaves the installed path empty.
use std::ffi::CString;
use std::fs;
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::{thread, time::Duration};

extern "C" {
    fn getppid() -> i32;
    fn renamex_np(a: *const i8, b: *const i8, flags: u32) -> i32;
}

fn swap(a: &Path, b: &Path) -> bool {
    let a = CString::new(a.as_os_str().as_bytes()).unwrap();
    let b = CString::new(b.as_os_str().as_bytes()).unwrap();
    unsafe { renamex_np(a.as_ptr(), b.as_ptr(), 2) == 0 }
}

fn main() {
    let mut args = std::env::args_os().skip(1);
    let pid: i32 = args.next().unwrap().to_str().unwrap().parse().unwrap();
    let live = PathBuf::from(args.next().unwrap());
    let stage = PathBuf::from(args.next().unwrap());
    let data = PathBuf::from(args.next().unwrap());
    let next = stage.join("STUB.app");
    let exe = live.join("Contents/MacOS/STUB");
    if !live.is_absolute() || live.extension().is_none_or(|s| s != "app")
        || stage.parent() != live.parent() || !stage.file_name().unwrap().to_string_lossy().starts_with(".stub-update-")
        || stage.is_symlink() || next.is_symlink() || live.is_symlink()
        || !std::env::current_exe().unwrap().canonicalize().unwrap().starts_with(live.join("Contents/Resources").canonicalize().unwrap())
    {
        return;
    }
    let mut pipe = std::io::stdout();
    if pipe.write_all(b"1").and_then(|_| pipe.flush()).is_err() { return; }
    for _ in 0..600 {
        if unsafe { getppid() } != pid { break; }
        thread::sleep(Duration::from_millis(100));
    }
    if unsafe { getppid() } == pid { return; }
    let rollback = || {
        let _ = Command::new(&exe).stdout(Stdio::null()).env("STUB_UPDATE_FAILED", "1").spawn();
        let _ = fs::remove_dir_all(&next);
        let _ = fs::remove_dir(&stage);
    };
    if !swap(&live, &next) {
        rollback();
        return;
    }
    if let Ok(mut child) = Command::new(&exe).stdout(Stdio::null()).env("STUB_UPDATED", "1").spawn() {
        let ready = data.join(format!("updated-{}", child.id()));
        for _ in 0..600 {
            let exited = child.try_wait();
            if ready.is_file() {
                let _ = fs::remove_file(ready);
                let _ = fs::remove_dir_all(&next);
                let _ = fs::remove_dir(&stage);
                return;
            }
            match exited {
                Ok(Some(_)) => break,
                Err(_) => return,
                Ok(None) => thread::sleep(Duration::from_millis(100)),
            }
        }
        // Never swap out a slow but still running app.
        if !matches!(child.try_wait(), Ok(Some(_))) { return; }
    }
    if swap(&live, &next) { rollback(); }
}
