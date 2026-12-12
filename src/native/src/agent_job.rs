use napi_derive::napi;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::null;
use windows_sys::Win32::System::{
    JobObjects::{AssignProcessToJobObject, CreateJobObjectW, TerminateJobObject},
    Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE},
};

// Keep a handle for this launch only. Normal completion releases the handle
// without killing background services the user may have started.
#[napi]
pub struct AgentJob {
    job: Option<OwnedHandle>,
}

#[napi]
impl AgentJob {
    #[napi]
    pub fn terminate(&self) -> bool {
        self.job
            .as_ref()
            .is_some_and(|job| unsafe { TerminateJobObject(job.as_raw_handle(), 1) != 0 })
    }

    #[napi]
    pub fn close(&mut self) {
        self.job = None;
    }
}

#[napi]
pub fn track_agent(pid: u32) -> Option<AgentJob> {
    // Both APIs return NULL on failure. OwnedHandle closes every successful
    // acquisition, including when nested jobs are unavailable on this host.
    unsafe {
        let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if process.is_null() {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(process);
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return None;
        }
        let job = OwnedHandle::from_raw_handle(job);
        if AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle()) == 0 {
            return None;
        }
        Some(AgentJob { job: Some(job) })
    }
}
