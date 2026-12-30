"""Exercise the real Python D-Bus binding against a private, memory-only service."""
import multiprocessing
import os
from pathlib import Path
import stat
import sys

# No system bus, no disk and no contact with a real UDisks service. Use this
# script exclusively under dbus-run-session. Redirect before importing dbus.
os.environ["DBUS_SYSTEM_BUS_ADDRESS"] = os.environ["DBUS_SESSION_BUS_ADDRESS"]
import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import usb

ROOT = "/org/freedesktop/UDisks2"
OBJ = ROOT + "/block_devices/fake"
DATA = b"nixflash-opaque-handle"


class Manager(dbus.service.Object):
    @dbus.service.method("org.freedesktop.DBus.ObjectManager", in_signature="", out_signature="a{oa{sa{sv}}}")
    def GetManagedObjects(self):
        return {OBJ: {usb.BLOCK: {"Size": dbus.UInt64(len(DATA))}}}


class Block(dbus.service.Object):
    @dbus.service.method(usb.BLOCK, in_signature="sa{sv}", out_signature="h")
    def OpenDevice(self, mode, options):
        assert mode == "rw"
        assert isinstance(options["flags"], dbus.Int32)
        assert options["flags"] == os.O_SYNC | os.O_EXCL | os.O_CLOEXEC
        fd = os.memfd_create("nixflash-synthetic-target")
        try:
            os.write(fd, DATA)
            return dbus.types.UnixFd(fd)
        finally:
            os.close(fd)


def serve(name, ready):
    DBusGMainLoop(set_as_default=True)
    bus = dbus.SessionBus(private=True)
    service = dbus.service.BusName(name, bus=bus, do_not_queue=True)
    objects = (Manager(service, ROOT), Block(service, OBJ))
    ready.send(len(objects))
    GLib.MainLoop().run()


if __name__ == "__main__":
    # Even outside CI this name cannot select a real storage service.
    usb.SERVICE = "org.nixflash.Fixture.p" + str(os.getpid())
    context = multiprocessing.get_context("spawn")
    reader, writer = context.Pipe(duplex=False)
    worker = context.Process(target=serve, args=(usb.SERVICE, writer))
    worker.start()
    try:
        assert reader.poll(15) and reader.recv() == 2
        client = usb.UDisks()
        assert client.objects()[OBJ][usb.BLOCK]["Size"] == len(DATA)
        with client.exclusive(OBJ) as fd:
            assert stat.S_ISREG(os.fstat(fd).st_mode)
            assert not os.get_inheritable(fd)
            assert os.pread(fd, len(DATA), 0) == DATA
        try:
            os.fstat(fd)
        except OSError:
            pass
        else:
            raise AssertionError("descriptor leaked")
        print("PASS: UDisks method signatures, flags and Unix FD transfer on a private D-Bus")
    finally:
        worker.terminate()
        worker.join(timeout=5)
        if worker.is_alive():
            worker.kill()
            worker.join()
