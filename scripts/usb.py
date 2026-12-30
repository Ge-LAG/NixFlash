"""USB installer writer. Only UDisks may open a target. Never open a device path."""
import contextlib
import fcntl
import hashlib
import json
import mmap
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time

import cache
import images

SERVICE = "org.freedesktop.UDisks2"
BLOCK = SERVICE + ".Block"
DRIVE = SERVICE + ".Drive"
PART = SERVICE + ".Partition"
FS = SERVICE + ".Filesystem"
SWAP = SERVICE + ".Swapspace"
DBUS_SITE = "@dbusSite@"
CHUNK = 4 * 1024 * 1024
LIFETIME = 300


def require(condition, reason="usb_changed"):
    if not condition:
        raise cache.Refused(reason)


def state_dir():
    return cache.private(Path.home() / ".local/share/nixflash/usb-v1")


class UDisks:
    """System bus only. The package supplies the binding even under Python -I."""
    def __init__(self):
        if DBUS_SITE.startswith("/nix/store/"):
            sys.path.insert(0, DBUS_SITE)
        try:
            import dbus
            self.dbus = dbus
            self.bus = dbus.SystemBus(private=True)
        except Exception:
            raise cache.Refused("usb_service") from None

    def objects(self):
        try:
            manager = self.bus.get_object(SERVICE, "/org/freedesktop/UDisks2", introspect=False)
            interface = self.dbus.Interface(manager, "org.freedesktop.DBus.ObjectManager")
            return interface.GetManagedObjects(timeout=12)
        except Exception:
            raise cache.Refused("usb_service") from None

    @contextlib.contextmanager
    def exclusive(self, obj):
        dbus = self.dbus
        try:
            block = self.bus.get_object(SERVICE, obj, introspect=False)
            flags = os.O_EXCL | os.O_SYNC | os.O_CLOEXEC
            options = dbus.Dictionary({"flags": dbus.Int32(flags)}, signature="sv")
            fd = dbus.Interface(block, BLOCK).OpenDevice("rw", options, timeout=120).take()
        except Exception:
            raise cache.Refused("usb_authorization") from None
        try:
            os.set_inheritable(fd, False)
            yield fd
        finally:
            os.close(fd)


def label(value):
    return " ".join(re.sub(r"[^a-zA-Z0-9._+() -]", " ", str(value)).split())[:80]


def devno(number):
    return f"{os.major(number)}:{os.minor(number)}"


def kernel(number):
    """Match the whole disk and *every* child with the independently enumerated objects."""
    disk = Path("/sys/dev/block", devno(number)).resolve(strict=True)
    require(any(re.fullmatch(r"usb[0-9]+", part) for part in disk.parts)
            and re.fullmatch(r"sd[a-z]+", disk.name))
    require((disk / "removable").read_text().strip() == "1"
            and (disk / "device/type").read_text().strip() == "0"
            and (disk / "queue/logical_block_size").read_text().strip() == "512")
    seq = int((disk / "diskseq").read_text())
    require(seq > 0)
    members = [disk] + [path.parent for path in disk.glob("*/partition")]
    for item in members:
        require(not any((item / "holders").iterdir()) and (item / "ro").read_text().strip() == "0")
    numbers = {(item / "dev").read_text().strip() for item in members}
    mounted = {line.split()[2] for line in Path("/proc/self/mountinfo").read_text().splitlines()}
    require(not numbers.intersection(mounted))
    return dict(seq=seq, path=str(disk), node="/dev/" + disk.name,
                capacity=int((disk / "size").read_text()) * 512, members=sorted(numbers))


def candidate(objects, obj):
    block = objects[obj][BLOCK]
    drive_id = block["Drive"]
    drive = objects[drive_id][DRIVE]
    # Removable alone also matches external USB SSDs. Thumb drives can have
    # non-extractable media, so check the thumb hint AND the kernel attribute.
    require(drive["ConnectionBus"] == "usb" and drive["Removable"] and drive["MediaAvailable"]
            and not drive["Optical"] and PART not in objects[obj])
    require(drive["MediaRemovable"] or drive.get("Media") == "thumb"
            or "thumb" in drive.get("MediaCompatibility", []))
    serial = str(drive["Serial"]).strip()
    model = label(drive["Model"])
    require(model and label(serial) and not re.fullmatch(r"0+", serial)
            and not re.search(r"\b(SSD|NVME|HDD)\b", model, re.I))
    number = int(block["DeviceNumber"])
    dev = kernel(number)
    size = int(block["Size"])
    require(0 < size < 2**53 and dev["capacity"] == size == int(drive["Size"]))
    children = []
    for path, interfaces in objects.items():
        child = interfaces.get(BLOCK)
        if not child or child.get("Drive") != drive_id:
            continue
        if path != obj:
            require(interfaces[PART]["Table"] == obj)
        require(not child["HintSystem"] and not child["HintIgnore"] and not child["ReadOnly"])
        require(FS not in interfaces or not interfaces[FS]["MountPoints"])
        require(SWAP not in interfaces and child["IdUsage"] in ("", "filesystem"))
        require(str(child["IdLabel"]).casefold() not in ("ventoy", "vtoyefi")
                and str(child["IdType"]).casefold() not in ("bitlocker", "swap", "crypto_luks"))
        children.append([devno(int(child["DeviceNumber"])), int(child["Size"]),
                         str(child["IdUUID"]), str(child["IdType"]), str(child["IdLabel"])])
    require(sorted(c[0] for c in children) == dev["members"])
    identity = [str(obj), str(drive_id), number, model, serial, dev, sorted(children)]
    return dict(id=cache.digest(cache.encode(identity)), model=model, serial_end=label(serial)[-6:],
                node=dev["node"], bytes=size, partitions=len(children) - 1,
                obj=str(obj), number=number, seq=dev["seq"])


def inventory(bus):
    snapshot = bus.objects()
    found = []
    blocked = 0
    for obj, kinds in snapshot.items():
        if PART in kinds or BLOCK not in kinds:
            continue
        drive = snapshot.get(kinds[BLOCK].get("Drive"), {}).get(DRIVE, {})
        if drive.get("ConnectionBus") != "usb":
            continue
        try:
            found.append(candidate(snapshot, obj))
        except (cache.Refused, KeyError, OSError, TypeError, ValueError, OverflowError):
            blocked += 1
    return found, blocked


def public(target):
    return {k: target[k] for k in ("id", "model", "serial_end", "node", "bytes", "partitions")}


def resolve(bus, key):
    matches = [t for t in inventory(bus)[0] if t["id"] == key]
    require(len(matches) == 1, "usb_device")
    return matches[0]


def check_fd(fd, target):
    st = os.fstat(fd)
    require(stat.S_ISBLK(st.st_mode) and st.st_rdev == target["number"], "usb_device")
    # Linux block ioctls for x86_64/aarch64. The disk sequence distinguishes
    # a replacement device even if it inherited the same major/minor pair.
    for request, width, expected in ((0x80081280, 8, target["seq"]),
                                     (0x80081272, 8, target["bytes"]), (0x1268, 4, 512)):
        require(int.from_bytes(fcntl.ioctl(fd, request, bytes(width)), sys.byteorder) == expected,
                "usb_device")
    status = fcntl.fcntl(fd, fcntl.F_GETFL)
    require(status & os.O_ACCMODE == os.O_RDWR and status & os.O_SYNC, "usb_device")
    fcntl.fcntl(fd, fcntl.F_SETFL, status | os.O_DIRECT)
    require(fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_DIRECT, "usb_device")


def source_info(file, checksum):
    require(file.is_absolute() and file.suffix == ".iso" and not os.path.lexists(file.with_suffix(".img")),
            "usb_image")
    raw = images.small(file.with_suffix(".json"), 65536)
    manifest = images.manifest(raw)
    require(manifest["builder"] == "nix" and manifest["architecture"] == "x86_64"
            and manifest["profile_kind"] == "installer" and manifest["encoding"] == "raw"
            and len(manifest["target_attribute"]) <= 256
            and re.fullmatch(r"packages\.x86_64-linux(?:\.[A-Za-z0-9_-]+)+",
                             manifest["target_attribute"])
            and checksum == manifest["sha256"] and manifest["size_bytes"] % 512 == 0,
            "usb_image")
    stamp = images.info(file)
    require(stamp and int(stamp[2]) == manifest["size_bytes"], "usb_image")
    return dict(file=str(file), stamp=stamp, manifest=cache.digest(raw),
                sha256=checksum, bytes=manifest["size_bytes"])


def known(file, manifest):
    directory = Path.home() / ".local/share/nixflash/jobs-v1"
    if directory.resolve() != directory:
        return False
    for path in directory.glob("*.json"):
        if re.fullmatch(r"[a-f0-9]{32}", path.stem):
            try:
                job = json.loads(images.small(path, 4 * images.BLOCK))
                if (job["state"] == "succeeded" and job["manifest"] == manifest
                        and job["location"]["image_path"] == str(file)
                        and job["location"]["manifest_path"] == str(file.with_suffix(".json"))):
                    return True
            except (ValueError, KeyError, TypeError, OSError, RuntimeError, cache.Refused):
                continue
    return False


def now():
    return int(time.clock_gettime(time.CLOCK_BOOTTIME))


def live(plan):
    require(plan["boot"] == Path("/proc/sys/kernel/random/boot_id").read_text().strip()
            and plan["issued"] <= now() < plan["issued"] + LIFETIME, "usb_expired")


def preview(bus, req):
    # The Rust dispatcher validates the El Torito/EFI structure before this call.
    file = Path(req["file"])
    src = source_info(file, req["sha256"])
    manifest = images.manifest(images.small(file.with_suffix(".json"), 65536))
    require(manifest == req["expected"], "usb_image")
    require(req.get("trusted_sha256") == src["sha256"] or known(file, manifest), "usb_trust")
    target = resolve(bus, req["target"])
    require(target["bytes"] >= src["bytes"], "usb_capacity")
    plan = dict(source=src, target=target["id"], issued=now(), nonce=secrets.token_hex(16),
                boot=Path("/proc/sys/kernel/random/boot_id").read_text().strip())
    token = cache.digest(cache.encode(plan))
    images.write_json(state_dir() / "plan.json", plan)
    return dict(token=token, target=public(target), sha256=src["sha256"], bytes=src["bytes"],
                phrase="USB " + token[:8].upper(), seconds=LIFETIME)


def consume(req):
    # Called under the account-wide operations lock. The latest plan wins,
    # and even failed authorization consumes it.
    path = state_dir() / "plan.json"
    plan = images.read_json(path, {})
    require(plan and req.get("token") == cache.digest(cache.encode(plan)), "usb_expired")
    path.unlink()
    require(set(req) == {"area", "action", "token", "confirm"}
            and req["confirm"] == "USB " + req["token"][:8].upper(), "usb_confirmation")
    live(plan)
    return plan


def copy_readback(source, fd, src, update):
    """Bounded transfer. Same pinned FD for writes, synchronization and direct reads."""
    total = src["bytes"]
    with mmap.mmap(-1, CHUNK) as page:
        for phase in ("write", "readback"):
            digest = hashlib.sha256()
            update(phase, 0)
            for pos in range(0, total, CHUNK):
                count = min(CHUNK, total - pos)
                with memoryview(page)[:count] as block:
                    if phase == "write":
                        require(source.readinto(block) == count, "usb_incomplete")
                        require(os.pwrite(fd, block, pos) == count, "usb_incomplete")
                    else:
                        require(os.preadv(fd, [block], pos) == count, "usb_readback")
                    digest.update(block)
                update(phase, pos + count)
            if phase == "write":
                update("sync", total)
                os.fsync(fd)
                require(not source.read(1) and digest.hexdigest() == src["sha256"], "usb_incomplete")
            else:
                require(digest.hexdigest() == src["sha256"], "usb_readback")


def write(bus, req):
    plan = consume(req)
    if bus is None:
        bus = UDisks()
    src = plan["source"]
    file = Path(src["file"])
    require(source_info(file, src["sha256"]) == src)
    target = resolve(bus, plan["target"])
    require(0 < src["bytes"] <= target["bytes"], "usb_capacity")
    last = [None, 0]

    def update(phase, done):
        instant = time.monotonic()
        if phase != last[0] or instant - last[1] > 1:
            images.write_json(state_dir() / "progress.json",
                              dict(token=req["token"], phase=phase, done=done, total=src["bytes"]))
            last[:] = [phase, instant]

    started = False
    try:
        with images.opened(file) as source:
            update("check", 0)
            require(images.transfer_bytes(source, limit=src["bytes"]) == src["sha256"], "usb_image")
            source.seek(0)
            live(plan)
            require(resolve(bus, target["id"]) == target)
            update("authorize", 0)
            with bus.exclusive(target["obj"]) as fd:
                # The drive could have changed while the user was answering polkit.
                check_fd(fd, target)
                require(resolve(bus, target["id"]) == target)
                require(src["stamp"] == images.stamp(os.fstat(source.fileno())))
                require(source_info(file, src["sha256"]) == src)
                live(plan)
                started = True
                copy_readback(source, fd, src, update)
                check_fd(fd, target)
    except Exception as error:
        if started and not (isinstance(error, cache.Refused) and str(error) == "usb_readback"):
            raise cache.Refused("usb_incomplete") from None
        raise
    return dict(readback=True, sha256=src["sha256"], bytes=src["bytes"],
                target=public(target), boot_observed=False)


def handle(req):
    if req["action"] == "progress":
        value = images.read_json(state_dir() / "progress.json", {})
        return value if value and req.get("token") == value["token"] else {}
    if req["action"] == "dismiss":
        path = state_dir() / "plan.json"
        plan = images.read_json(path, {})
        if plan and req.get("token") == cache.digest(cache.encode(plan)):
            path.unlink()
        return {}
    if req["action"] == "write":
        return write(None, req)
    bus = UDisks()
    if req["action"] == "list":
        targets, blocked = inventory(bus)
        return dict(drives=[public(t) for t in targets], blocked=blocked)
    if req["action"] == "preview":
        return preview(bus, req)
    raise cache.Refused("usb_invalid")
