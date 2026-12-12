use super::Target;
use napi::{Env, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use std::{collections::HashMap, ffi::c_void, path::Path};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM},
    Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute},
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
    UI::WindowsAndMessaging::*,
};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
};

fn process_name(pid: u32) -> String {
    let mut path = vec![0u16; 32768];
    let mut n = path.len() as u32;
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return String::new();
        }
        let ok = QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut n);
        CloseHandle(handle);
        if ok == 0 {
            return String::new();
        }
    }
    Path::new(&String::from_utf16_lossy(&path[..n as usize]))
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
}

struct Scan {
    targets: Vec<Target>,
    matches: Vec<bool>,
    processes: HashMap<u32, String>,
}

// EnumWindows invokes us synchronously with a pointer to the live Scan on this thread.
// Only return matches to JS. Do not retain unrelated titles or send them over IPC.
unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> i32 {
    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if style & WS_EX_APPWINDOW == 0
            && (style & WS_EX_TOOLWINDOW != 0 || !GetWindow(hwnd, GW_OWNER).is_null())
        {
            return 1;
        }
        let mut cloaked = 0u32;
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            4,
        );
        if cloaked & 1 != 0 {
            return 1;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let scan = &mut *(data as *mut Scan);
        let name = scan
            .processes
            .entry(pid)
            .or_insert_with(|| process_name(pid));
        if name.is_empty() || !scan.targets.iter().any(|t| t.names.contains(name)) {
            return 1;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return 1;
        }
        let mut title = vec![0u16; (len.min(32767) + 1) as usize];
        let n = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
        if n <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&title[..n as usize]).to_lowercase();
        for (t, matched) in scan.targets.iter().zip(&mut scan.matches) {
            *matched |= t.names.contains(name) && title.contains(&t.title);
        }
    }
    1
}

pub struct Detect(Vec<Target>);
impl Task for Detect {
    type Output = Vec<bool>;
    type JsValue = Vec<bool>;
    fn compute(&mut self) -> Result<Vec<bool>> {
        let mut scan = Scan {
            matches: vec![false; self.0.len()],
            targets: std::mem::take(&mut self.0),
            processes: HashMap::new(),
        };
        if unsafe { EnumWindows(Some(visit), (&mut scan as *mut Scan) as LPARAM) } == 0 {
            return Err(napi::Error::from_reason("EnumWindows failed"));
        }
        Ok(scan.matches)
    }
    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}
#[napi]
pub fn detect(targets: Vec<Target>) -> AsyncTask<Detect> {
    AsyncTask::new(Detect(targets))
}

pub struct Registered;
impl Task for Registered {
    type Output = Vec<String>;
    type JsValue = Vec<String>;
    fn compute(&mut self) -> Result<Vec<String>> {
        let mut names = Vec::new();
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
        let path = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
        for root in [
            user.open_subkey(path),
            machine.open_subkey(path),
            machine.open_subkey(r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        ]
        .into_iter()
        .flatten()
        {
            for id in root.enum_keys().flatten() {
                let Ok(icon) = root
                    .open_subkey(id)
                    .and_then(|k| k.get_value::<String, _>("DisplayIcon"))
                else {
                    continue;
                };
                let file = icon
                    .rsplit_once(',')
                    .filter(|(_, n)| n.trim().parse::<i32>().is_ok())
                    .map_or(icon.as_str(), |(path, _)| path);
                let file = Path::new(file.trim().trim_matches('"'));
                if file
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
                    && file.is_file()
                {
                    names.push(
                        file.file_stem()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_lowercase(),
                    );
                }
            }
        }
        let packages = user.open_subkey(r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages")
            .map_err(|e| napi::Error::from_reason(e.to_string()))?;
        for package in packages.enum_keys().flatten() {
            match package
                .split('_')
                .next()
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str()
            {
                "openai.codex" => names.push("codex".into()),
                "claude" => names.push("claude".into()),
                _ => {}
            }
        }
        Ok(names)
    }
    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn registered_apps() -> AsyncTask<Registered> {
    AsyncTask::new(Registered)
}
