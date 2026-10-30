#!/usr/bin/env python3
"""A disposable real bash/Readline PTY. JSON is only the parent control transport."""

import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def emit(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def winsize(fd):
    rows, cols, _, _ = struct.unpack("HHHH", fcntl.ioctl(fd, termios.TIOCGWINSZ, b"\0" * 8))
    return {"cols": cols, "rows": rows}


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


root, initial_cols, initial_rows, prompt = sys.argv[1:]
initial_cols, initial_rows = int(initial_cols), int(initial_rows)
pid, master = pty.fork()
if pid == 0:
    os.chdir(root)
    resize(0, initial_cols, initial_rows)
    environment = os.environ.copy()
    for variable in ("COLUMNS", "LINES", "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS"):
        environment.pop(variable, None)
    environment.update({"HOME": root, "HISTFILE": "/dev/null", "TERM": "xterm-256color",
                        "PS1": prompt, "PS2": "> ", "PROMPT_COMMAND": "", "LC_ALL": "C",
                        "INPUTRC": os.path.join(root, "inputrc")})
    os.execve("/bin/bash", ["/bin/bash", "--noprofile", "--norc", "-i"], environment)

resize(master, initial_cols, initial_rows)
emit({"type": "ready", "pid": pid, **winsize(master)})
incoming = b""
running = True
try:
    while running:
        readable, _, _ = select.select([master, 0], [], [], 0.2)
        if master in readable:
            try:
                output = os.read(master, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                output = b""
            if not output:
                break
            emit({"type": "data", "data": base64.b64encode(output).decode("ascii")})
        if 0 in readable:
            chunk = os.read(0, 65536)
            if not chunk:
                break
            incoming += chunk
            while b"\n" in incoming:
                line, incoming = incoming.split(b"\n", 1)
                command = json.loads(line)
                operation = command["type"]
                if operation == "write":
                    data = base64.b64decode(command["data"])
                    while data:
                        count = os.write(master, data)
                        data = data[count:]
                elif operation == "resize":
                    resize(master, command["cols"], command["rows"])
                    emit({"type": "size", "request": command.get("request"), **winsize(master)})
                elif operation == "snapshot":
                    emit({"type": "snapshot", "request": command["request"], **winsize(master)})
                elif operation == "stop":
                    running = False
                    break
finally:
    try:
        os.kill(pid, signal.SIGHUP)
    except ProcessLookupError:
        pass
    deadline = time.monotonic() + 1.5
    status = None
    while time.monotonic() < deadline:
        try:
            reaped, status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            reaped = pid
        if reaped:
            break
        time.sleep(0.02)
    else:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            _, status = os.waitpid(pid, 0)
        except ChildProcessError:
            pass
    os.close(master)
    emit({"type": "exit", "status": status})
