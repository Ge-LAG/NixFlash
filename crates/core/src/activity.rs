//! A bounded projection of Nix internal-json events. Never expose log text,
//! full paths, cache URLs, or arbitrary event fields to consumers.

use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct Activity {
    pub component: Option<String>,
    pub building: u64,
    pub downloading: u64,
    /// Nix-reported completed builds. The estimate can change as Nix discovers
    /// dependencies and does not include substitutions or image export.
    pub built: u64,
    pub expected: Option<u64>,
}

pub type SharedActivity = Arc<Mutex<Activity>>;

// Nix libutil/logging.hh. ActivityType and ResultType are distinct enums.
const ACT_BUILDS: u64 = 104;
const ACT_BUILD: u64 = 105;
const ACT_SUBSTITUTE: u64 = 108;
const RES_PROGRESS: u64 = 105;
const MAX_ACTIVE: usize = 2048;
const MAX_LINE: usize = 32 * 1024;

enum Job {
    Builds { done: u64, expected: u64 },
    Build(Option<String>),
    Substitute(Option<String>),
}

pub(crate) struct Tracker {
    shared: SharedActivity,
    active: BTreeMap<u64, Job>,
    completed: u64,
    closed_expected: u64,
    line: Vec<u8>,
    discarding: bool,
    changed: bool,
}

impl Tracker {
    pub(crate) fn new(shared: SharedActivity) -> Self {
        let mut tracker = Self {
            shared,
            active: BTreeMap::new(),
            completed: 0,
            closed_expected: 0,
            line: Vec::new(),
            discarding: false,
            changed: true,
        };
        tracker.publish();
        tracker
    }

    pub(crate) fn feed(&mut self, data: &[u8]) {
        for part in data.split_inclusive(|&byte| byte == b'\n') {
            if self.line.len() + part.len() > MAX_LINE {
                self.discarding = true;
            }
            if !self.discarding {
                self.line.extend_from_slice(part);
            }
            if part.ends_with(b"\n") {
                if !self.discarding {
                    if let Some(event) = self
                        .line
                        .strip_prefix(b"@nix ")
                        .and_then(|record| serde_json::from_slice::<Value>(record).ok())
                    {
                        self.record(&event);
                    }
                }
                self.line.clear();
                self.discarding = false;
            }
        }
        if self.changed {
            self.publish();
        }
    }

    fn record(&mut self, event: &Value) {
        let Some(id) = event["id"].as_u64() else {
            return;
        };
        let kind = event["type"].as_u64();
        match event["action"].as_str() {
            Some("start") => {
                if self.active.len() >= MAX_ACTIVE || self.active.contains_key(&id) {
                    return;
                }
                let job = match kind {
                    Some(ACT_BUILDS) => Job::Builds {
                        done: 0,
                        expected: 0,
                    },
                    Some(ACT_BUILD) => Job::Build(component(&event["fields"][0])),
                    Some(ACT_SUBSTITUTE) => Job::Substitute(component(&event["fields"][0])),
                    _ => return,
                };
                self.active.insert(id, job);
            }
            Some("stop") => match self.active.remove(&id) {
                // Retain only the work already reported by a finished worker.
                // A stop by itself says nothing about successful completion.
                Some(Job::Builds { done, expected }) => {
                    self.completed = self.completed.saturating_add(done);
                    self.closed_expected = self.closed_expected.saturating_add(expected);
                }
                Some(_) => {}
                None => return,
            },
            Some("result") if kind == Some(RES_PROGRESS) => {
                // Nix Worker reports [done, expected, running, failed].
                // Download byte counters use this same result type.
                let Some(Job::Builds { done, expected }) = self.active.get_mut(&id) else {
                    return;
                };
                let fields = &event["fields"];
                let (Some(count), Some(total)) = (fields[0].as_u64(), fields[1].as_u64()) else {
                    return;
                };
                if count > total {
                    return;
                }
                *done = count;
                *expected = total;
            }
            _ => return,
        }
        self.changed = true;
    }

    fn publish(&mut self) {
        // A slow observer must never block the stderr drain thread.
        let Ok(mut shared) = self.shared.try_lock() else {
            return;
        };
        let mut state = Activity {
            built: self.completed,
            ..Activity::default()
        };
        let mut total = self.closed_expected;
        let mut build = None;
        let mut substitute = None;
        for job in self.active.values() {
            match job {
                Job::Builds { done, expected } => {
                    state.built = state.built.saturating_add(*done);
                    total = total.saturating_add(*expected);
                }
                Job::Build(name) => {
                    state.building += 1;
                    build = build.or(name.as_ref());
                }
                Job::Substitute(name) => {
                    state.downloading += 1;
                    substitute = substitute.or(name.as_ref());
                }
            }
        }
        state.component = build.or(substitute).cloned();
        state.expected = (total > 0).then_some(total);
        *shared = state;
        self.changed = false;
    }
}

impl Drop for Tracker {
    fn drop(&mut self) {
        // Abrupt exits can leave open activities. Keep the last progress data.
        self.active
            .retain(|_, job| matches!(job, Job::Builds { .. }));
        self.publish();
    }
}

fn component(field: &Value) -> Option<String> {
    let path = field.as_str()?.strip_prefix("/nix/store/")?;
    let (hash, name) = path.split_once('-')?;
    let name = name.strip_suffix(".drv").unwrap_or(name);
    if hash.len() != 32
        || !hash
            .bytes()
            .all(|c| b"0123456789abcdfghijklmnpqrsvwxyz".contains(&c))
        || !(1..=96).contains(&name.len())
        || !name.as_bytes()[0].is_ascii_alphanumeric()
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+-._".contains(&c))
    {
        return None;
    }
    Some(name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragmented_events_and_overlapping_jobs() {
        let shared = SharedActivity::default();
        let mut tracker = Tracker::new(shared.clone());
        let log = br#"@nix {"action":"start","id":1,"type":108,"fields":["/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bash","https://secret"]}
@nix {"action":"start","id":2,"type":105,"fields":["/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-linux-6.12.drv","",1,1]}
@nix {"action":"start","id":2,"type":105}
@nix {"action":"start","id":3,"type":105}
@nix {"action":"result","id":1,"type":105,"fields":[100000,500000,0,0]}
"#;
        for chunk in log.chunks(7) {
            tracker.feed(chunk);
        }
        let state = shared.lock().unwrap().clone();
        assert_eq!((state.building, state.downloading), (2, 1));
        assert_eq!(state.component.as_deref(), Some("linux-6.12"));
        assert_eq!((state.built, state.expected), (0, None));
        tracker.feed(b"@nix {\"action\":\"stop\",\"id\":2}\n");
        assert_eq!(shared.lock().unwrap().component.as_deref(), Some("bash"));
        drop(tracker);
        let state = shared.lock().unwrap();
        assert_eq!((state.building, state.downloading, state.built), (0, 0, 0));
        assert!(state.component.is_none());
    }

    #[test]
    fn only_build_group_progress_counts() {
        let shared = SharedActivity::default();
        let mut tracker = Tracker::new(shared.clone());
        tracker.feed(
            br#"@nix {"action":"start","id":11,"type":104}
@nix {"action":"result","id":11,"type":105,"fields":[3,10,1,1]}
@nix {"action":"result","id":11,"type":105,"fields":[4,12,2,1]}
@nix {"action":"result","id":11,"type":105,"fields":[9,1,0,0]}
@nix {"action":"start","id":12,"type":104}
@nix {"action":"result","id":12,"type":105,"fields":[2,2,0,0]}
@nix {"action":"stop","id":12}
@nix {"action":"stop","id":12}
@nix {"action":"result","id":12,"type":105,"fields":[9,9,0,0]}
@nix {"action":"stop","id":11}
"#,
        );
        let state = shared.lock().unwrap();
        assert_eq!((state.built, state.expected), (6, Some(14)));
    }

    #[test]
    fn bounded_while_consumer_is_busy_and_recovers() {
        let shared = SharedActivity::default();
        let mut tracker = Tracker::new(shared.clone());
        let busy = shared.lock().unwrap();
        for id in 0..MAX_ACTIVE + 5 {
            tracker.feed(
                format!("@nix {{\"action\":\"start\",\"id\":{id},\"type\":105}}\n").as_bytes(),
            );
        }
        assert_eq!(tracker.active.len(), MAX_ACTIVE);
        drop(busy);
        tracker.feed(b"\n");
        assert_eq!(shared.lock().unwrap().building, MAX_ACTIVE as u64);
        tracker.feed(b"@nix {\"action\":\"stop\",\"id\":2}\n");
        assert_eq!(shared.lock().unwrap().building, MAX_ACTIVE as u64 - 1);
    }

    #[test]
    fn ignore_broken_records_and_never_expose_arbitrary_text() {
        let shared = SharedActivity::default();
        let mut tracker = Tracker::new(shared.clone());
        tracker.feed(&[b'x'; MAX_LINE]);
        tracker.feed(br#"@nix {"action":"start","id":1,"type":105}
@nix invalid
@nix {"action":"msg","msg":"secret"}
@nix {"action":"start","id":2,"type":105,"fields":["/home/secret"],"text":"secret"}
@nix {"action":"start","id":3,"type":105,"fields":["/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-name/secret"]}
@nix {"action":"start","id":4,"type":108,"fields":["/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-x\u001b[0msecret"]}
"#);
        let state = shared.lock().unwrap();
        assert_eq!((state.building, state.downloading), (2, 1));
        assert!(state.component.is_none());
        assert!(!serde_json::to_string(&*state).unwrap().contains("secret"));
    }
}
