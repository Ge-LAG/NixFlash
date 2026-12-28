//! Read-only host measurements. No paths, hardware identifiers or raw sensor
//! strings cross the UI boundary. Missing data stays missing, never zero.
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct HostMetrics {
    pub cpu_percent: Option<f64>,
    pub memory_used_bytes: Option<u64>,
    pub memory_total_bytes: Option<u64>,
    pub temperature_c: Option<f64>,
    pub power_w: Option<f64>,
    pub power_source: Option<&'static str>,
}

#[derive(Debug, Default)]
pub struct HostSampler {
    previous: Option<[u64; 8]>,
}

impl HostSampler {
    pub fn sample(&mut self) -> HostMetrics {
        if cfg!(target_os = "linux") {
            self.sample_from(Path::new("/proc"), Path::new("/sys/class"))
        } else {
            HostMetrics::default()
        }
    }

    fn sample_from(&mut self, proc: &Path, class: &Path) -> HostMetrics {
        let current = counters(&proc.join("stat"));
        let previous = std::mem::replace(&mut self.previous, current);
        let mut metrics = HostMetrics {
            cpu_percent: previous.zip(current).and_then(|(a, b)| usage(a, b)),
            ..HostMetrics::default()
        };
        if let Ok(info) = fs::read_to_string(proc.join("meminfo")) {
            let total = kib(&info, "MemTotal:").filter(|&v| v > 0);
            metrics.memory_total_bytes = total;
            metrics.memory_used_bytes =
                total.and_then(|n| n.checked_sub(kib(&info, "MemAvailable:")?));
        }
        for dir in entries(&class.join("hwmon"), "hwmon") {
            let Ok(name) = fs::read_to_string(dir.join("name")) else {
                continue;
            };
            match name.trim() {
                // temp1 is Tctl on k10temp, and the package on coretemp.
                "k10temp" | "coretemp" | "cpu_thermal" => {
                    if let Some(value) = temperature(&dir.join("temp1_input")) {
                        metrics.temperature_c =
                            Some(metrics.temperature_c.map_or(value, |v| v.max(value)));
                    }
                }
                // AMDGPU reports SoC power on APUs and GPU power on discrete cards.
                // Do not infer total system consumption or use a configured cap.
                "amdgpu" if metrics.power_w.is_none() => {
                    metrics.power_w = ["power1_average", "power1_input"].iter().find_map(|file| {
                        let uw = fs::read_to_string(dir.join(file))
                            .ok()?
                            .trim()
                            .parse::<u64>()
                            .ok()?;
                        Some(uw as f64 / 1_000_000.0)
                    });
                    metrics.power_source = metrics.power_w.map(|_| "amdgpu");
                }
                _ => {}
            }
        }
        if metrics.temperature_c.is_none() {
            metrics.temperature_c = entries(&class.join("thermal"), "thermal_zone")
                .filter_map(|dir| {
                    let name = fs::read_to_string(dir.join("type")).ok()?;
                    match name.trim() {
                        "cpu-thermal" | "cpu_thermal" | "soc-thermal" | "x86_pkg_temp" => {
                            temperature(&dir.join("temp"))
                        }
                        _ => None,
                    }
                })
                .reduce(f64::max);
        }
        metrics
    }
}

fn entries<'a>(root: &Path, prefix: &'a str) -> impl Iterator<Item = std::path::PathBuf> + 'a {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(move |entry| entry.file_name().to_string_lossy().starts_with(prefix))
        .map(|entry| entry.path())
}

fn temperature(path: &Path) -> Option<f64> {
    let mc = fs::read_to_string(path).ok()?.trim().parse::<i32>().ok()?;
    // Exclude sensor fault sentinels. This isn't a thermal limit.
    (-50_000..=200_000)
        .contains(&mc)
        .then_some(mc as f64 / 1000.0)
}

fn kib(info: &str, key: &str) -> Option<u64> {
    let mut fields = info
        .lines()
        .find_map(|line| line.strip_prefix(key))?
        .split_whitespace();
    let value = fields.next()?.parse::<u64>().ok()?;
    if fields.next()? != "kB" {
        return None;
    }
    value.checked_mul(1024)
}

fn counters(path: &Path) -> Option<[u64; 8]> {
    let line = BufReader::new(fs::File::open(path).ok()?)
        .lines()
        .next()?
        .ok()?;
    let mut fields = line.split_whitespace();
    if fields.next()? != "cpu" {
        return None;
    }
    // Guest time is already counted in user and nice.
    let mut counts = [0; 8];
    for count in &mut counts {
        *count = fields.next()?.parse().ok()?;
    }
    Some(counts)
}

fn usage(previous: [u64; 8], current: [u64; 8]) -> Option<f64> {
    let (mut total, mut active) = (0_u64, 0_u64);
    for (index, now) in current.into_iter().enumerate() {
        let delta = now.checked_sub(previous[index])?;
        total = total.checked_add(delta)?;
        if !matches!(index, 3 | 4) {
            // idle and iowait
            active += delta;
        }
    }
    if total == 0 {
        return None;
    }
    Some(active as f64 / total as f64 * 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_requires_two_valid_samples_and_excludes_guest_and_iowait() {
        let root = tempfile::tempdir().unwrap();
        let proc = root.path();
        let mut sampler = HostSampler::default();
        let mut sample = |data: &str| {
            fs::write(proc.join("stat"), data).unwrap();
            sampler.sample_from(proc, proc).cpu_percent
        };
        assert_eq!(sample("cpu 10 0 0 2 0 0 0 0 0 0"), None);
        assert_eq!(sample("cpu 18 0 0 3 1 0 0 0 5 0\ncpu0 0 0"), Some(80.0));
        assert_eq!(sample("cpu 18 0 0 3 1 0 0 0"), None);
        assert_eq!(sample("cpu 1 0 0 3 1 0 0 0"), None);
        assert_eq!(sample("cpu0 4 0 0 3 1 0 0 0"), None);
        assert_eq!(sample("cpu 8 0 0 3 1 0 0 0"), None);
    }

    #[test]
    fn uses_available_memory_and_never_guesses_missing_values() {
        let root = tempfile::tempdir().unwrap();
        let proc = root.path();
        let mut sampler = HostSampler::default();
        let initial = sampler.sample_from(proc, proc);
        assert!(initial.memory_total_bytes.is_none() && initial.power_w.is_none());
        fs::write(
            proc.join("meminfo"),
            "MemTotal: 1024 kB\nMemFree: 1 kB\nMemAvailable: 512 kB",
        )
        .unwrap();
        let metrics = sampler.sample_from(proc, proc);
        assert_eq!(metrics.memory_total_bytes, Some(1_048_576));
        assert_eq!(metrics.memory_used_bytes, Some(524_288));
        fs::write(proc.join("meminfo"), "MemTotal: 1 kB\nMemAvailable: 2 kB").unwrap();
        assert_eq!(sampler.sample_from(proc, proc).memory_used_bytes, None);
    }

    #[test]
    fn linux_sensors_separate_cpu_temperature_and_soc_power() {
        let root = tempfile::tempdir().unwrap();
        let class = root.path();
        let cpu = class.join("hwmon/hwmon0");
        let gpu = class.join("hwmon/hwmon1");
        let mut sampler = HostSampler::default();
        fs::create_dir_all(&cpu).unwrap();
        fs::create_dir_all(&gpu).unwrap();
        fs::write(gpu.join("name"), "amdgpu\n").unwrap();
        fs::write(gpu.join("temp1_input"), "66000").unwrap();
        fs::write(gpu.join("power1_cap"), "110000000").unwrap();
        let metrics = sampler.sample_from(class, class);
        assert!(metrics.temperature_c.is_none() && metrics.power_source.is_none());
        fs::write(cpu.join("name"), "k10temp").unwrap();
        fs::write(cpu.join("temp1_input"), "71400\n").unwrap();
        fs::write(gpu.join("power1_average"), "45750000\n").unwrap();
        let metrics = sampler.sample_from(class, class);
        assert_eq!(metrics.temperature_c, Some(71.4));
        assert_eq!(metrics.power_w, Some(45.75));
        assert_eq!(metrics.power_source, Some("amdgpu"));
        fs::write(gpu.join("power1_average"), "NaN").unwrap();
        fs::write(gpu.join("power1_input"), "12000000").unwrap();
        assert_eq!(sampler.sample_from(class, class).power_w, Some(12.0));
    }

    #[test]
    fn pi_thermal_zone_is_selected_by_type() {
        let root = tempfile::tempdir().unwrap();
        let class = root.path();
        let zone = class.join("thermal/thermal_zone2");
        let mut sampler = HostSampler::default();
        fs::create_dir_all(&zone).unwrap();
        fs::write(zone.join("type"), "gpu-thermal").unwrap();
        fs::write(zone.join("temp"), "55500").unwrap();
        assert_eq!(sampler.sample_from(class, class).temperature_c, None);
        fs::write(zone.join("type"), "cpu-thermal\n").unwrap();
        assert_eq!(sampler.sample_from(class, class).temperature_c, Some(55.5));
        fs::write(zone.join("temp"), "-273150").unwrap();
        assert_eq!(sampler.sample_from(class, class).temperature_c, None);
    }
}
