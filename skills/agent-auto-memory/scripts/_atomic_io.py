# -*- coding: utf-8 -*-
"""UTF-8 memory writes with locking, CAS, atomic replace, and one previous version per target."""
import contextlib
import datetime
import hashlib
import io
import json
import os
import shutil
import tempfile
import time

LOCK_TIMEOUT_SECONDS = 15.0
STALE_LOCK_SECONDS = 120.0


def read_text(path):
    with io.open(path, "r", encoding="utf-8", newline="") as fh:
        return fh.read().replace("\r\n", "\n")


def file_revision(path):
    try:
        with open(path, "rb") as fh:
            return hashlib.sha256(fh.read()).hexdigest()
    except FileNotFoundError:
        return "absent"


@contextlib.contextmanager
def memory_lock(path, timeout=LOCK_TIMEOUT_SECONDS):
    lock = path + ".amem.lock"
    deadline = time.monotonic() + timeout
    while True:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, "w", encoding="ascii", newline="\n") as fh:
                fh.write("pid=%d\ntime=%.6f\n" % (os.getpid(), time.time()))
            break
        except FileExistsError:
            try:
                if time.time() - os.path.getmtime(lock) > STALE_LOCK_SECONDS:
                    os.unlink(lock)
                    continue
            except FileNotFoundError:
                continue
            if time.monotonic() >= deadline:
                raise RuntimeError("等待记忆锁超时：%s" % lock)
            time.sleep(0.05)
    try:
        yield
    finally:
        try:
            os.unlink(lock)
        except FileNotFoundError:
            pass


def atomic_write_text(path, text, expected_revision=None):
    """Write UTF-8/LF atomically; reject an external concurrent change."""
    parent = os.path.dirname(os.path.abspath(path)) or os.curdir
    os.makedirs(parent, exist_ok=True)
    current = file_revision(path)
    if expected_revision is not None and current != expected_revision:
        raise RuntimeError("记忆文件在本次写入期间被其他进程修改；已中止，请重新读取：%s" % path)
    fd, tmp = tempfile.mkstemp(prefix=".amem-", suffix=".tmp", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        if os.path.exists(path):
            try:
                shutil.copymode(path, tmp)
            except OSError:
                pass
        if expected_revision is not None and file_revision(path) != expected_revision:
            raise RuntimeError("记忆文件在原子替换前发生并发变化；已中止：%s" % path)
        os.replace(tmp, path)
        tmp = None
    finally:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)


def _atomic_copy(source, target):
    parent = os.path.dirname(os.path.abspath(target)) or os.curdir
    os.makedirs(parent, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".amem-copy-", suffix=".tmp", dir=parent)
    os.close(fd)
    try:
        shutil.copy2(source, tmp)
        with open(tmp, "r+b") as fh:
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, target)
        tmp = None
    finally:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)


def backup_previous(path, scratch):
    """Keep exactly one previous version and one source metadata file for this target."""
    if not os.path.isfile(path):
        return None
    source = os.path.abspath(path)
    key = hashlib.sha256(source.encode("utf-8")).hexdigest()[:16]
    directory = os.path.join(os.path.abspath(scratch), key)
    os.makedirs(directory, exist_ok=True)
    backup = os.path.join(directory, os.path.basename(source) + ".previous")
    metadata = os.path.join(directory, "source.json")
    revision = file_revision(source)
    _atomic_copy(source, backup)
    body = json.dumps({
        "version": 1,
        "source": source,
        "revision": revision,
        "backedUpAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }, ensure_ascii=False, indent=2) + "\n"
    atomic_write_text(metadata, body, file_revision(metadata))
    return backup


def restore_previous(path, backup):
    """Restore one previous-version copy and verify its revision."""
    if not backup or not os.path.isfile(backup):
        raise RuntimeError("找不到可恢复的上一版：%s" % backup)
    expected = file_revision(backup)
    _atomic_copy(backup, path)
    observed = file_revision(path)
    if observed != expected:
        raise RuntimeError("恢复上一版后 revision 不一致：%s" % path)
    return observed
