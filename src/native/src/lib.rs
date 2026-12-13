use napi::{Env, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
mod agent_job;
#[cfg(windows)]
mod file_clipboard;

#[napi(object)]
pub struct Target {
    pub names: Vec<String>,
    pub title: String,
}

// NSWorkspace updates its list on the main run loop. No osascript process per tick.
#[cfg(target_os = "macos")]
#[napi]
pub fn detect(targets: Vec<Target>) -> Vec<bool> {
    use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};
    let apps = NSWorkspace::sharedWorkspace().runningApplications();
    let mut names = std::collections::HashSet::new();
    for i in 0..apps.count() {
        let app = apps.objectAtIndex(i);
        if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
            continue;
        }
        if let Some(name) = app.localizedName() {
            names.insert(name.to_string().to_lowercase());
        }
        if let Some(exe) = app.executableURL().and_then(|url| url.lastPathComponent()) {
            names.insert(exe.to_string().to_lowercase());
        }
    }
    targets
        .iter()
        .map(|t| t.names.iter().any(|n| names.contains(n)))
        .collect()
}

// Keep the 200k vocabulary cold on the board. Even first use and long inputs run off the UI thread.
pub struct Count(String);

impl Task for Count {
    type Output = u32;
    type JsValue = u32;

    fn compute(&mut self) -> Result<u32> {
        static ENCODER: std::sync::LazyLock<tiktoken::CoreBpe> =
            std::sync::LazyLock::new(tiktoken::encoding::o200k_base);
        // The previous JS meter treated each UTF-8 BOM as two tokens, even inside pasted code.
        let mut parts = self.0.split('\u{feff}');
        let mut count = ENCODER.count(parts.next().unwrap_or_default());
        for part in parts {
            count += 2 + ENCODER.count(part);
        }
        Ok(count as u32)
    }

    fn resolve(&mut self, _: Env, count: u32) -> Result<u32> {
        Ok(count)
    }
}

#[napi]
pub fn count_tokens(text: String) -> AsyncTask<Count> {
    AsyncTask::new(Count(text))
}
