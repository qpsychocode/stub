use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use windows_sys::Win32::{
    Foundation::GlobalFree,
    System::{
        DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
        Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
    },
};

const CF_HDROP: u32 = 15;

// DROPFILES followed by a double-NUL-terminated UTF-16 file list.
fn drop_files(path: &str) -> Vec<u16> {
    let mut data = vec![20, 0, 0, 0, 0, 0, 0, 0, 1, 0];
    data.extend(path.encode_utf16());
    data.extend([0, 0]);
    data
}

#[napi]
pub fn copy_file_drop(owner: Buffer, path: String) -> bool {
    let Ok(bytes) = owner.as_ref().try_into() else {
        return false;
    };
    let hwnd = usize::from_ne_bytes(bytes) as *mut std::ffi::c_void;
    if hwnd.is_null() || path.is_empty() || path.contains('\0') {
        return false;
    }
    let data = drop_files(&path);
    // Windows owns the movable allocation only after successful SetClipboardData.
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2);
        if handle.is_null() {
            return false;
        }
        let dest = GlobalLock(handle);
        if dest.is_null() {
            GlobalFree(handle);
            return false;
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), dest.cast(), data.len());
        GlobalUnlock(handle);
        if OpenClipboard(hwnd) != 0 {
            let ok = EmptyClipboard() != 0 && !SetClipboardData(CF_HDROP, handle).is_null();
            CloseClipboard();
            if ok {
                return true;
            }
        }
        GlobalFree(handle);
        false
    }
}

#[test]
fn single_file_list() {
    let path = r"C:\мой проект\🐈.png";
    let data = drop_files(path);
    assert_eq!(data[0], 20);
    assert_eq!(data[8], 1);
    assert_eq!(String::from_utf16(&data[10..data.len() - 2]).unwrap(), path);
    assert_eq!(&data[data.len() - 2..], [0, 0]);
}
