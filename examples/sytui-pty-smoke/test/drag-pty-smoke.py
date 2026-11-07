import fcntl
import json
import os
import pty
import select
import signal
import shutil
import subprocess
import struct
import sys
import tempfile
import termios
import time
from pathlib import Path


ACTIVE_INPUTS = []
ACTIVE_CHECKPOINTS = []
CLEANUP_WAITID_FLAGS = ("P_PID", "WEXITED", "WNOHANG", "WNOWAIT")


def cleanup_capability_error():
    missing = []
    if not callable(getattr(os, "waitid", None)):
        missing.append("os.waitid")
    missing.extend(
        f"os.{name}"
        for name in CLEANUP_WAITID_FLAGS
        if not isinstance(getattr(os, name, None), int)
    )
    if not missing:
        return None
    return (
        f"drag PTY cleanup requires {', '.join(missing)}; "
        "use Python 3.13+ on macOS or another interpreter with these POSIX waitid APIs; "
        "set PYTHON to a compatible interpreter"
    )


def require_cleanup_capabilities():
    message = cleanup_capability_error()
    if message is not None:
        raise RuntimeError(message)


class TerminalScreen:
    def __init__(self, columns, rows):
        self.columns = columns
        self.rows = rows
        self.cells = [[" "] * columns for _ in range(rows)]
        self.row = 0
        self.column = 0
        self.state = "ground"
        self.sequence = bytearray()
        self.saved_cursor = (0, 0)

    def resize(self, columns, rows):
        cells = [[" "] * columns for _ in range(rows)]
        for row in range(min(self.rows, rows)):
            cells[row][: min(self.columns, columns)] = self.cells[row][: min(self.columns, columns)]
        self.cells = cells
        self.columns = columns
        self.rows = rows
        self.row = min(self.row, rows - 1)
        self.column = min(self.column, columns - 1)

    def feed(self, data):
        for byte in data:
            if self.state == "ground":
                if byte == 0x1B:
                    self.state = "escape"
                elif byte == 0x0D:
                    self.column = 0
                elif byte == 0x0A:
                    self.row = min(self.rows - 1, self.row + 1)
                elif byte == 0x08:
                    self.column = max(0, self.column - 1)
                elif 0x20 <= byte < 0x7F:
                    self.cells[self.row][self.column] = chr(byte)
                    self.column = min(self.columns - 1, self.column + 1)
            elif self.state == "escape":
                if byte == ord("["):
                    self.state = "csi"
                    self.sequence.clear()
                elif byte == ord("]"):
                    self.state = "osc"
                elif byte == ord("7"):
                    self.saved_cursor = (self.row, self.column)
                    self.state = "ground"
                elif byte == ord("8"):
                    self.row, self.column = self.saved_cursor
                    self.state = "ground"
                else:
                    self.state = "ground"
            elif self.state == "csi":
                if 0x40 <= byte <= 0x7E:
                    self.apply_csi(bytes(self.sequence).decode("ascii", "ignore"), chr(byte))
                    self.state = "ground"
                else:
                    self.sequence.append(byte)
            elif self.state == "osc":
                if byte == 0x07:
                    self.state = "ground"
                elif byte == 0x1B:
                    self.state = "osc-escape"
            elif self.state == "osc-escape":
                self.state = "ground" if byte == ord("\\") else "osc"

    def apply_csi(self, sequence, final):
        private = sequence.startswith("?")
        parameters = sequence[1:] if private else sequence
        values = []
        for value in parameters.split(";"):
            try:
                values.append(int(value))
            except ValueError:
                values.append(0)

        def parameter(index, fallback=1):
            value = values[index] if index < len(values) else 0
            return fallback if value == 0 else value

        if final in ("H", "f"):
            self.row = max(0, min(self.rows - 1, parameter(0) - 1))
            self.column = max(0, min(self.columns - 1, parameter(1) - 1))
        elif final in ("G", "`"):
            self.column = max(0, min(self.columns - 1, parameter(0) - 1))
        elif final == "d":
            self.row = max(0, min(self.rows - 1, parameter(0) - 1))
        elif final in ("C", "a"):
            self.column = min(self.columns - 1, self.column + parameter(0))
        elif final == "D":
            self.column = max(0, self.column - parameter(0))
        elif final == "s":
            self.saved_cursor = (self.row, self.column)
        elif final == "u":
            self.row, self.column = self.saved_cursor
        elif final == "J":
            mode = values[0] if values else 0
            if mode in (2, 3):
                self.cells = [[" "] * self.columns for _ in range(self.rows)]
            elif mode == 0:
                self.cells[self.row][self.column :] = [" "] * (self.columns - self.column)
                for row in range(self.row + 1, self.rows):
                    self.cells[row] = [" "] * self.columns
        elif final == "K":
            mode = values[0] if values else 0
            start = 0 if mode == 1 else self.column
            end = self.columns if mode in (0, 2) else self.column + 1
            self.cells[self.row][start:end] = [" "] * (end - start)

    def text(self):
        return "\n".join("".join(row) for row in self.cells)


def read_json_lines(path):
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    result = []
    for line in lines:
        try:
            result.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return result


def read_coordinates(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def pump(master, screen, output, seconds=0.05):
    ready, _, _ = select.select([master], [], [], seconds)
    if not ready:
        return
    try:
        chunk = os.read(master, 65536)
    except OSError:
        return
    output.extend(chunk)
    screen.feed(chunk)


def child_exit_status(child):
    # WNOWAIT pins the child PID until cleanup has finished signaling its group.
    status = os.waitid(os.P_PID, child, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    return status.si_status if status is not None and status.si_pid == child else None


def wait_until(master, child, screen, output, predicate, description, timeout=6):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        pump(master, screen, output)
        if predicate():
            return
        status = child_exit_status(child)
        if status is not None:
            raise AssertionError(f"PTY app exited before {description}: {status}")
    raise AssertionError(f"PTY timed out waiting for {description}; visible screen:\n{screen.text()}")


def remember_sgr_input(value, label, written, started_ns, error=None):
    ACTIVE_INPUTS.append(
        {
            "label": label,
            "startedMonotonicNs": started_ns,
            "finishedMonotonicNs": time.monotonic_ns(),
            "bytesHex": value.hex(),
            "requested": len(value),
            "written": written,
            "error": error,
        }
    )
    del ACTIVE_INPUTS[:-16]


def send(master, value, label=None):
    is_sgr_input = value.startswith(b"\x1b[<")
    started_ns = time.monotonic_ns() if is_sgr_input else None
    try:
        written = os.write(master, value)
    except OSError as error:
        if started_ns is not None:
            remember_sgr_input(value, label, 0, started_ns, str(error))
        raise
    if started_ns is not None:
        remember_sgr_input(value, label, written, started_ns)
    if written != len(value):
        raise AssertionError("PTY input was not fully written")


def wait_action(master, child, screen, output, trace_path, start, predicate, description, timeout=6):
    events = []
    observed = start

    def matched():
        nonlocal events, observed
        events = read_json_lines(trace_path)
        for event in events[observed:]:
            ACTIVE_CHECKPOINTS.append(
                {"observedMonotonicNs": time.monotonic_ns(), "event": event}
            )
        del ACTIVE_CHECKPOINTS[:-16]
        observed = len(events)
        return any(predicate(event) for event in events[start:])

    try:
        wait_until(master, child, screen, output, matched, description, timeout)
    except AssertionError as error:
        raise AssertionError(f"{error}\nAction trace: {events}") from error
    return next(event for event in events[start:] if predicate(event))


def wait_key(master, child, screen, output, trace_path, start, key):
    return wait_action(
        master,
        child,
        screen,
        output,
        trace_path,
        start,
        lambda event: event.get("kind") == "key" and event.get("key", "").lower() == key.lower(),
        f"parsed {key} key",
    )


def wait_coordinates(master, child, screen, output, coordinate_path, columns, order, status):
    coordinates = None

    def ready():
        nonlocal coordinates
        coordinates = read_coordinates(coordinate_path)
        if coordinates is None:
            return False
        state = coordinates.get("state", {})
        publication = coordinates.get("publication", {})
        return (
            state.get("sceneRevision") == publication.get("sceneRevision")
            == publication.get("accessibilityRevision")
            and state.get("viewport", {}).get("columns") == columns
            and state.get("viewport", {}).get("rows") == 24
            and state.get("items") == order
            and state.get("status") == status
            and coordinates.get("alpha") is not None
            and coordinates.get("beta") is not None
        )

    wait_until(master, child, screen, output, ready, f"{columns}-column hit regions for {order}")
    assert_coordinate_witness(coordinates)
    return coordinates


def rectangle_contains(point, rectangle):
    if rectangle is None:
        return True
    column = point["column"] - 1
    row = point["row"] - 1
    return (
        rectangle["column"] <= column < rectangle["column"] + rectangle["width"]
        and rectangle["row"] <= row < rectangle["row"] + rectangle["height"]
    )


def assert_coordinate_witness(coordinates):
    publication = coordinates["publication"]
    revision = publication["sceneRevision"]
    assert isinstance(publication["frameId"], str) and publication["frameId"]
    assert publication["accessibilityRevision"] == revision
    assert coordinates["state"]["sceneRevision"] == revision
    for item_id, button_id in (("alpha", "21"), ("beta", "22")):
        point = coordinates[item_id]
        region = point["region"]
        assert region["sceneRevision"] == revision
        # ownerId is the target's layout parent (native placement owner: it supplies the
        # owner span that clips the region), not the node that carries the binding. Button
        # labels pass hits through, so the button itself is the target and its parent
        # container (the task list, node 20) is the owner; the drag route is resolved from
        # the target, which is why the drag below still works. Before label hit-through the
        # Text label was the target and the button (21/22) the owner.
        assert region["targetId"] == button_id and region["ownerId"] == "20", region
        assert rectangle_contains(point, region["rect"])
        assert rectangle_contains(point, region["clipRect"])
        assert isinstance(region["targetId"], str) and region["targetId"]
    assert not rectangle_contains(coordinates["beta"], coordinates["alpha"]["region"]["rect"])
    assert not rectangle_contains(coordinates["alpha"], coordinates["beta"]["region"]["rect"])


def wait_pointer_route_receipt(master, child, screen, output, trace_path, start, coordinates, item_id):
    point = coordinates[item_id]
    region = point["region"]
    column = point["column"] - 1
    row = point["row"] - 1

    def matches(event):
        if event.get("kind") != "mouse-receipt":
            return False
        return any(
            receipt.get("event", {}).get("action") == "press"
            and receipt.get("event", {}).get("column") == column
            and receipt.get("event", {}).get("row") == row
            and receipt.get("targetId") == region["targetId"]
            and receipt.get("pointer", {}).get("ownerId") == region["ownerId"]
            for receipt in event.get("routedReceipts") or []
        )

    receipt = wait_action(
        master,
        child,
        screen,
        output,
        trace_path,
        start,
        matches,
        f"accepted {item_id} pointer receipt",
    )
    route = next(
        routed
        for routed in receipt["routedReceipts"]
        if routed.get("event", {}).get("action") == "press"
        and routed.get("event", {}).get("column") == column
        and routed.get("event", {}).get("row") == row
        and routed.get("targetId") == region["targetId"]
        and routed.get("pointer", {}).get("ownerId") == region["ownerId"]
    )
    assert route["viewport"] == coordinates["state"]["viewport"]


def wait_screen(master, child, screen, output, marker):
    wait_until(
        master,
        child,
        screen,
        output,
        lambda: marker in screen.text(),
        f"visible frame containing {marker!r}",
    )


def wait_for_phase(master, child, screen, output, trace_path, phase, item_id, previous):
    return wait_action(
        master,
        child,
        screen,
        output,
        trace_path,
        previous,
        lambda event: event.get("phase") == phase and event.get("itemId") == item_id,
        f"{phase} action for {item_id}",
    )


def wait_for_process_exit(master, child, screen, output, trace_path, timeout=6):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        pump(master, screen, output)
        status = os.waitid(os.P_PID, child, os.WEXITED | os.WNOHANG | os.WNOWAIT)
        if status is not None and status.si_pid == child:
            events = read_json_lines(trace_path)
            restoration = next(
                (event for event in events if event.get("kind") == "restoration"), None
            )
            if restoration is None or restoration.get("equal") is not True:
                raise AssertionError(f"terminal mode restoration failed: {restoration}")
            return status
    raise AssertionError(f"PTY app did not exit; visible screen:\n{screen.text()}")


def terminal_readiness(master, output):
    def mode_active(enabled, disabled):
        return output.rfind(enabled) > output.rfind(disabled)

    modes = {
        "mouseButtonMotionActive": mode_active(b"\x1b[?1002h", b"\x1b[?1002l"),
        "sgrMouseActive": mode_active(b"\x1b[?1006h", b"\x1b[?1006l"),
    }
    try:
        local_flags = termios.tcgetattr(master)[3]
    except OSError as error:
        modes["rawInput"] = None
        modes["termiosError"] = str(error)
    else:
        modes["rawInput"] = not local_flags & (termios.ICANON | termios.ECHO)
    return modes


def print_failure_evidence(master, trace_path, output):
    try:
        evidence = {
            "capturedMonotonicNs": time.monotonic_ns(),
            "terminalReadiness": terminal_readiness(master, output),
            "sgrInputWrites": ACTIVE_INPUTS,
            "observedCheckpoints": ACTIVE_CHECKPOINTS,
            "actionTraceTail": read_json_lines(trace_path)[-16:],
        }
        print(f"PTY failure evidence: {json.dumps(evidence, sort_keys=True)}", file=sys.stderr)
    except Exception as error:
        print(f"PTY failure evidence unavailable: {error!r}", file=sys.stderr)


OWNER_CANCEL_SIGNALS = (signal.SIGTERM, signal.SIGINT)


class OwnerCancelled(BaseException):
    """Raised in the owner by SIGTERM or SIGINT so protected cleanup runs first."""

    def __init__(self, signum):
        super().__init__(signum)
        self.signum = signum


def install_owner_cancellation():
    def cancel(signum, _frame):
        raise OwnerCancelled(signum)

    for cancel_signal in OWNER_CANCEL_SIGNALS:
        signal.signal(cancel_signal, cancel)


def fork_owned_pty(child_main):
    """Fork a PTY child while owner cancellation signals are deferred.

    The parent returns with those signals still blocked. Its caller must enter the
    protected try/finally that owns the child and master first, then restore the
    returned mask, so a cancellation can never arrive between acquisition and
    protected cleanup. child_main runs in the child with default signal handling
    and must replace the process image; the child never returns to the caller.
    """
    previous_mask = signal.pthread_sigmask(signal.SIG_BLOCK, OWNER_CANCEL_SIGNALS)
    try:
        child, master = pty.fork()
    except BaseException:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous_mask)
        raise
    if child == 0:
        try:
            for cancel_signal in OWNER_CANCEL_SIGNALS:
                signal.signal(cancel_signal, signal.SIG_DFL)
            signal.pthread_sigmask(signal.SIG_SETMASK, previous_mask)
            child_main()
        finally:
            os._exit(127)
    return child, master, previous_mask


def cleanup_owned_child(child, master):
    try:
        try:
            status = child_exit_status(child)
        except ChildProcessError:
            return
        try:
            os.killpg(child, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except PermissionError:
            # Some POSIX hosts reject signals to a group containing only its exited leader.
            if status is None:
                raise
        deadline = time.monotonic() + 0.5
        while time.monotonic() < deadline:
            if status is None:
                try:
                    status = child_exit_status(child)
                except ChildProcessError:
                    return
            time.sleep(0.01)
        try:
            os.killpg(child, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except PermissionError:
            if status is None:
                raise
        reaped_leader = False
        deadline = time.monotonic() + 0.5
        while time.monotonic() < deadline:
            try:
                waited, _ = os.waitpid(-child, os.WNOHANG)
            except ChildProcessError:
                if reaped_leader:
                    return
                raise
            if waited == child:
                reaped_leader = True
            time.sleep(0.01)
        raise TimeoutError("PTY child did not exit after SIGKILL")
    finally:
        os.close(master)


def reap_owned_child(child):
    waited, status = os.waitpid(child, os.WNOHANG)
    if waited != child:
        raise TimeoutError("PTY child exited before its final reap")
    return status


def pointer_step(master, child, screen, output, trace_path, phase, item_id, code, point, suffix):
    previous = len(read_json_lines(trace_path))
    send(
        master,
        f"\x1b[<{code};{point['column']};{point['row']}{suffix}".encode(),
        f"{phase}:{item_id}",
    )
    return wait_for_phase(master, child, screen, output, trace_path, phase, item_id, previous)


def test_native_route_trace(node, app_path, directory):
    trace_path = os.path.join(directory, "native-route-trace-self-test.jsonl")
    Path(trace_path).touch()
    environment = os.environ.copy()
    environment.update(
        {
            "SYTUI_PTY_DRAG_COORDINATES": os.path.join(directory, "unused-coordinates.json"),
            "SYTUI_PTY_DRAG_TRACE": trace_path,
            "SYTUI_PTY_DRAG_ROUTE_TRACE_TEST": "1",
        }
    )
    result = subprocess.run(
        [node, app_path],
        cwd=directory,
        env=environment,
        capture_output=True,
        text=True,
        timeout=6,
        check=False,
    )
    if result.returncode != 0 or result.stdout or result.stderr:
        raise AssertionError(
            f"native route trace self-check failed: {result.returncode}; "
            f"stdout={result.stdout!r}; stderr={result.stderr!r}"
        )


def test_coordinate_publication(node, app_path, directory):
    trace_path = os.path.join(directory, "coordinate-publication-self-test.jsonl")
    Path(trace_path).touch()
    environment = os.environ.copy()
    environment.update(
        {
            "SYTUI_PTY_DRAG_COORDINATES": os.path.join(directory, "unused-coordinates.json"),
            "SYTUI_PTY_DRAG_TRACE": trace_path,
            "SYTUI_PTY_DRAG_PUBLICATION_TEST": "1",
        }
    )
    result = subprocess.run(
        [node, app_path],
        cwd=directory,
        env=environment,
        capture_output=True,
        text=True,
        timeout=6,
        check=False,
    )
    if result.returncode != 0 or result.stdout or result.stderr:
        raise AssertionError(
            f"coordinate publication self-check failed: {result.returncode}; "
            f"stdout={result.stdout!r}; stderr={result.stderr!r}"
        )


def test_width(node, program, columns, consumer=None):
    require_cleanup_capabilities()
    ACTIVE_INPUTS.clear()
    ACTIVE_CHECKPOINTS.clear()
    with tempfile.TemporaryDirectory(prefix="sytui-drag-pty-", dir=consumer) as directory:
        coordinate_path = os.path.join(directory, "coordinates.json")
        trace_path = os.path.join(directory, "actions.jsonl")
        app_path = program
        if consumer is not None:
            app_path = os.path.join(directory, "drag-app.mjs")
            shutil.copyfile(program, app_path)
        if columns == 20:
            test_native_route_trace(node, app_path, directory)
            test_coordinate_publication(node, app_path, directory)
        Path(trace_path).touch()
        environment = os.environ.copy()
        environment.update(
            {
                "COLUMNS": str(columns),
                "LINES": "24",
                "TERM": "xterm-256color",
                "COLORTERM": "truecolor",
                "NO_COLOR": "1",
                "SYTUI_PTY_DRAG_COORDINATES": coordinate_path,
                "SYTUI_PTY_DRAG_TRACE": trace_path,
            }
        )

        def exec_app():
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, columns, 0, 0))
            os.execve(node, [node, app_path], environment)

        child, master, signal_mask = fork_owned_pty(exec_app)
        output = bytearray()
        finished = False
        try:
            signal.pthread_sigmask(signal.SIG_SETMASK, signal_mask)
            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, columns, 0, 0))
            os.set_blocking(master, False)
            screen = TerminalScreen(columns, 24)
            wait_screen(master, child, screen, output, "Ready")
            send(master, b"\x1b[<0;1;1M\x1b[<0;1;1m", "startup-mouse-probe")
            wait_coordinates(
                master,
                child,
                screen,
                output,
                coordinate_path,
                columns,
                ["alpha", "beta"],
                "Ready",
            )
            if b"\x1b[?1006h" not in output or b"\x1b[?1002h" not in output:
                raise AssertionError("PTY app did not enable SGR button-motion reporting")

            tab_start = len(read_json_lines(trace_path))
            send(master, b"\t")
            wait_key(master, child, screen, output, trace_path, tab_start, "tab")
            keyboard = None
            for attempt in range(3):
                start = len(read_json_lines(trace_path))
                send(master, b"\x1b[A")
                try:
                    keyboard = wait_action(
                        master,
                        child,
                        screen,
                        output,
                        trace_path,
                        start,
                        lambda event: event.get("phase") == "keyboard",
                        "focused keyboard route",
                        timeout=0.5,
                    )
                    break
                except AssertionError:
                    if attempt == 2:
                        raise
                    tab_start = len(read_json_lines(trace_path))
                    send(master, b"\t")
                    wait_key(master, child, screen, output, trace_path, tab_start, "tab")
            assert keyboard is not None and keyboard["inputRoute"] == "keyboard"
            focused_item = keyboard["itemId"]
            if keyboard["dispatchOk"]:
                moved = keyboard
                key_name = "up"
            else:
                keyboard_start = len(read_json_lines(trace_path))
                send(master, b"\x1b[B")
                moved = wait_for_phase(
                    master,
                    child,
                    screen,
                    output,
                    trace_path,
                    "keyboard",
                    focused_item,
                    keyboard_start,
                )
                key_name = "down"
            assert moved["dispatchOk"] is True
            expected_order = moved["items"]
            wait_screen(master, child, screen, output, "Order " + "/".join(expected_order))
            move_status = "Moved up" if key_name == "up" else "Moved down"
            if columns >= 40:
                move_status = f"Moved {focused_item} {key_name}"
            wait_screen(master, child, screen, output, move_status)

            reverse = b"\x1b[B" if key_name == "up" else b"\x1b[A"
            reverse_start = len(read_json_lines(trace_path))
            send(master, reverse)
            restored = wait_for_phase(
                master, child, screen, output, trace_path, "keyboard", focused_item, reverse_start
            )
            assert restored["dispatchOk"] is True and restored["items"] == ["alpha", "beta"]
            restore_direction = "down" if key_name == "up" else "up"
            logical_restore_status = f"Moved {focused_item} {restore_direction}"
            assert restored["status"] == logical_restore_status
            wait_screen(master, child, screen, output, "Order alpha/beta")
            restore_status = (
                f"Moved {restore_direction}"
                if columns < 40
                else logical_restore_status
            )
            wait_screen(master, child, screen, output, restore_status)
            send(master, b"\x1b[<0;1;1M\x1b[<0;1;1m", "refresh-before-reject")
            points = wait_coordinates(
                master,
                child,
                screen,
                output,
                coordinate_path,
                columns,
                ["alpha", "beta"],
                restore_status,
            )

            invalid_press_start = len(read_json_lines(trace_path))
            invalid_press = pointer_step(
                master, child, screen, output, trace_path, "press", "beta", 0, points["beta"], "M"
            )
            assert invalid_press["inputRoute"] == "pointer"
            assert invalid_press["itemId"] == "beta"
            wait_pointer_route_receipt(
                master, child, screen, output, trace_path, invalid_press_start, points, "beta"
            )
            pointer_step(
                master, child, screen, output, trace_path, "move", "beta", 32, {"column": 1, "row": 1}, "M"
            )
            invalid_release = pointer_step(
                master,
                child,
                screen,
                output,
                trace_path,
                "release",
                "beta",
                0,
                {"column": 1, "row": 1},
                "m",
            )
            assert invalid_release["targetId"] is None
            assert invalid_release["items"] == ["alpha", "beta"]
            assert invalid_release["status"] == "Drop rejected"
            wait_screen(master, child, screen, output, "Drop rejected")
            wait_screen(master, child, screen, output, "Order alpha/beta")
            send(master, b"\x1b[<0;1;1M\x1b[<0;1;1m", "refresh-before-accept")
            points = wait_coordinates(
                master,
                child,
                screen,
                output,
                coordinate_path,
                columns,
                ["alpha", "beta"],
                "Drop rejected",
            )
            valid_press_start = len(read_json_lines(trace_path))
            valid_press = pointer_step(
                master, child, screen, output, trace_path, "press", "beta", 0, points["beta"], "M"
            )
            assert valid_press["itemId"] == "beta"
            wait_pointer_route_receipt(
                master, child, screen, output, trace_path, valid_press_start, points, "beta"
            )
            pointer_step(
                master, child, screen, output, trace_path, "move", "beta", 32, points["alpha"], "M"
            )
            valid_release = pointer_step(
                master, child, screen, output, trace_path, "release", "beta", 0, points["alpha"], "m"
            )
            assert valid_release["dispatchOk"] is True
            assert valid_release["targetId"] == "alpha"
            assert valid_release["items"] == ["beta", "alpha"]
            assert valid_release["status"] == "Dropped beta before alpha"
            wait_screen(
                master,
                child,
                screen,
                output,
                "Drop accepted" if columns < 40 else "Dropped beta before alpha",
            )
            wait_screen(master, child, screen, output, "Order beta/alpha")
            send(master, b"\x1b[<0;1;1M\x1b[<0;1;1m", "refresh-before-resize")
            points = wait_coordinates(
                master,
                child,
                screen,
                output,
                coordinate_path,
                columns,
                ["beta", "alpha"],
                "Drop accepted" if columns < 40 else "Dropped beta before alpha",
            )

            pointer_step(
                master, child, screen, output, trace_path, "press", "alpha", 0, points["alpha"], "M"
            )
            pointer_step(
                master, child, screen, output, trace_path, "move", "alpha", 32, points["beta"], "M"
            )
            new_columns = columns - 1
            # This dispatchAsync event exercises the public resize route, not a physical SIGWINCH.
            resize_start = len(read_json_lines(trace_path))
            send(master, b"r")
            cancel = wait_for_phase(
                master,
                child,
                screen,
                output,
                trace_path,
                "cancel",
                "alpha",
                0,
            )
            assert cancel["items"] == ["beta", "alpha"] and cancel["status"] == "Drag cancelled"
            public_resize = wait_action(
                master,
                child,
                screen,
                output,
                trace_path,
                resize_start,
                lambda event: event.get("kind") == "public-resize",
                "public resize route result",
            )
            assert public_resize["ok"] is True and public_resize["route"] == "resize"
            resize_request = next(
                event
                for event in read_json_lines(trace_path)[resize_start:]
                if event.get("kind") == "resize-request"
            )
            assert resize_request["columns"] == new_columns
            wait_screen(master, child, screen, output, "Drag cancelled")
            send(master, b"q")
            status = wait_for_process_exit(master, child, screen, output, trace_path)
            if status.si_code != os.CLD_EXITED or status.si_status != 0:
                raise AssertionError(f"PTY app exited unexpectedly: {status}")
            for mode in (b"\x1b[?1002l", b"\x1b[?1006l", b"\x1b[?1049l", b"\x1b[?2004l"):
                if mode not in output:
                    raise AssertionError(f"PTY mode was not restored: {mode!r}")
            finished = True
        except Exception:
            try:
                print_failure_evidence(master, trace_path, output)
                print(f"Action trace: {read_json_lines(trace_path)}", file=sys.stderr)
                print(f"PTY output tail: {bytes(output[-2500:])!r}", file=sys.stderr)
            except Exception as error:
                print(f"PTY failure diagnostics unavailable: {error!r}", file=sys.stderr)
            raise
        finally:
            if not finished:
                cleanup_owned_child(child, master)
            else:
                try:
                    reap_owned_child(child)
                finally:
                    os.close(master)

        print(f"PTY drag/drop, keyboard, public resize cancel, and restoration at {columns} columns: PASS")


def test_physical_resize(node, program, consumer=None):
    require_cleanup_capabilities()
    with tempfile.TemporaryDirectory(prefix="sytui-physical-resize-pty-", dir=consumer) as directory:
        trace_path = os.path.join(directory, "events.jsonl")
        app_path = program
        if consumer is not None:
            app_path = os.path.join(directory, "physical-resize-app.mjs")
            shutil.copyfile(program, app_path)
        Path(trace_path).touch()
        environment = os.environ.copy()
        environment.update(
            {
                "COLUMNS": "20",
                "LINES": "24",
                "TERM": "xterm-256color",
                "COLORTERM": "truecolor",
                "NO_COLOR": "1",
                "SYTUI_PTY_RESIZE_TRACE": trace_path,
            }
        )

        def exec_app():
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 20, 0, 0))
            os.execve(node, [node, app_path], environment)

        child, master, signal_mask = fork_owned_pty(exec_app)
        output = bytearray()
        finished = False
        try:
            signal.pthread_sigmask(signal.SIG_SETMASK, signal_mask)
            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 20, 0, 0))
            os.set_blocking(master, False)
            initial_termios = termios.tcgetattr(master)
            screen = TerminalScreen(20, 24)
            ready = wait_action(
                master,
                child,
                screen,
                output,
                trace_path,
                0,
                lambda event: event.get("kind") == "ready",
                "ready app",
            )
            rect = ready["rect"]
            column = rect["column"] + rect["width"] // 2 + 1
            row = rect["row"] + rect["height"] // 2 + 1
            send(master, f"\x1b[<0;{column};{row}M".encode())
            wait_action(
                master,
                child,
                screen,
                output,
                trace_path,
                0,
                lambda event: event.get("kind") == "action" and event.get("phase") == "press",
                "drag press",
            )
            send(master, f"\x1b[<32;{column + 3};{row}M".encode())
            wait_action(
                master,
                child,
                screen,
                output,
                trace_path,
                0,
                lambda event: event.get("kind") == "action" and event.get("phase") == "move",
                "drag move",
            )

            resize_start = len(read_json_lines(trace_path))
            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 19, 0, 0))
            os.kill(child, signal.SIGWINCH)
            screen.resize(19, 24)
            cancel = wait_action(
                master,
                child,
                screen,
                output,
                trace_path,
                resize_start,
                lambda event: event.get("kind") == "action" and event.get("phase") == "cancel",
                "drag cancellation",
            )
            resize = wait_action(
                master,
                child,
                screen,
                output,
                trace_path,
                resize_start,
                lambda event: event.get("kind") == "resize",
                "19x24 viewport publication",
            )
            assert cancel["phase"] == "cancel"
            assert resize["viewport"] == {"columns": 19, "rows": 24}, resize
            wait_screen(master, child, screen, output, "viewport 19x24")
            after_resize = read_json_lines(trace_path)[resize_start:]
            assert sum(event.get("kind") == "action" and event.get("phase") == "cancel" for event in after_resize) == 1
            assert sum(event.get("kind") == "resize" for event in after_resize) == 1

            send(master, b"q")
            status = wait_for_process_exit(master, child, screen, output, trace_path)
            assert status.si_code == os.CLD_EXITED and status.si_status == 0, status
            assert termios.tcgetattr(master) == initial_termios
            run = next(event for event in read_json_lines(trace_path) if event.get("kind") == "run")
            assert run["outcome"] == "closed", run
            for mode in (b"\x1b[?1002l", b"\x1b[?1006l", b"\x1b[?1049l", b"\x1b[?2004l"):
                if mode not in output:
                    raise AssertionError(f"PTY mode was not restored: {mode!r}")
            finished = True
        except Exception:
            print(f"Action trace: {read_json_lines(trace_path)}", file=sys.stderr)
            print(f"PTY output tail: {bytes(output[-2500:])!r}", file=sys.stderr)
            raise
        finally:
            if not finished:
                cleanup_owned_child(child, master)
            else:
                try:
                    reap_owned_child(child)
                finally:
                    os.close(master)


def main():
    install_owner_cancellation()
    try:
        run(sys.argv[1:])
    except OwnerCancelled as cancelled:
        print(f"drag PTY owner cancelled by signal {cancelled.signum}", file=sys.stderr)
        # Protected cleanup has completed; report the cancellation truthfully by
        # terminating through the same signal, not as a pass or ordinary failure.
        signal.signal(cancelled.signum, signal.SIG_DFL)
        signal.pthread_sigmask(signal.SIG_UNBLOCK, {cancelled.signum})
        os.kill(os.getpid(), cancelled.signum)
        raise SystemExit(128 + cancelled.signum)


def run(arguments):
    if arguments == ["--test-capability-guard"]:
        test_cleanup_capability_guard()
        print("cleanup capability guard: PASS")
        return
    require_cleanup_capabilities()
    if arguments == ["--check-cleanup-support"]:
        print("drag PTY cleanup capabilities: PASS")
        return
    if arguments == ["--test-cleanup"]:
        test_child_cleanup()
        print("owned PTY child cleanup: PASS")
        return
    if arguments == ["--test-owner-cancellation"]:
        test_owner_cancellation()
        print("owner cancellation cleanup: PASS")
        return
    if len(arguments) == 2 and arguments[0] == "--owner-cancellation-fixture":
        owner_cancellation_fixture(arguments[1])
        return
    if len(arguments) not in (3, 4, 5):
        raise SystemExit("usage: drag-pty-smoke.py NODE APP COLUMNS [PUBLIC_CONSUMER] [physical]")
    if len(arguments) == 5:
        if arguments[4] != "physical":
            raise SystemExit("the only supported optional mode is physical")
        consumer = arguments[3] or None
        test_physical_resize(arguments[0], arguments[1], consumer)
        print("physical 20x24 to 19x24: PASS")
        return
    node, program, columns = arguments[0], arguments[1], int(arguments[2])
    consumer = arguments[3] if len(arguments) == 4 and arguments[3] else None
    test_width(node, program, columns, consumer)


def owner_cancellation_fixture(ready_path):
    """Own a SIGTERM-ignoring PTY child exactly as the production tests do."""

    def hold():
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        os.write(1, b"ready")
        while True:
            time.sleep(1)

    child, master, signal_mask = fork_owned_pty(hold)
    try:
        signal.pthread_sigmask(signal.SIG_SETMASK, signal_mask)
        deadline = time.monotonic() + 5
        ready = b""
        while not ready.startswith(b"ready"):
            if time.monotonic() >= deadline:
                raise TimeoutError("owner cancellation fixture child did not start")
            if select.select([master], [], [], 0.05)[0]:
                ready += os.read(master, 64)
        Path(ready_path).write_text(str(child), encoding="utf-8")
        while True:
            time.sleep(1)
    finally:
        cleanup_owned_child(child, master)
        try:
            os.fstat(master)
            master_closed = False
        except OSError:
            master_closed = True
        print(f"cleanup-complete master-closed={master_closed}", flush=True)


def test_owner_cancellation():
    require_cleanup_capabilities()
    with tempfile.TemporaryDirectory(prefix="sytui-owner-cancel-") as directory:
        ready_path = os.path.join(directory, "child.pid")
        owner = subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "--owner-cancellation-fixture", ready_path],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        child = None
        try:
            deadline = time.monotonic() + 5
            while child is None:
                if time.monotonic() >= deadline or owner.poll() is not None:
                    raise AssertionError("owner cancellation fixture did not publish its child")
                try:
                    child = int(Path(ready_path).read_text(encoding="utf-8"))
                except (FileNotFoundError, ValueError):
                    time.sleep(0.01)
            os.kill(owner.pid, signal.SIGTERM)
            started = time.monotonic()
            stdout, stderr = owner.communicate(timeout=3)
            if time.monotonic() - started > 2.5:
                raise AssertionError("cancelled owner cleanup exceeded its bound")
            if owner.returncode != -signal.SIGTERM:
                raise AssertionError(
                    f"cancelled owner reported {owner.returncode}, not SIGTERM termination: {stderr}"
                )
            if "cleanup-complete master-closed=True" not in stdout:
                raise AssertionError(f"owner cancellation skipped protected cleanup: {stdout!r}")
            if f"cancelled by signal {int(signal.SIGTERM)}" not in stderr:
                raise AssertionError(f"owner cancellation was not reported: {stderr!r}")
            deadline = time.monotonic() + 0.5
            while True:
                try:
                    os.killpg(child, 0)
                except ProcessLookupError:
                    break
                if time.monotonic() >= deadline:
                    raise AssertionError("cancelled owner leaked its PTY child group")
                time.sleep(0.01)
        finally:
            if owner.poll() is None:
                owner.kill()
                owner.wait()
            if child is not None:
                try:
                    os.killpg(child, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass


def test_child_cleanup():
    require_cleanup_capabilities()

    def force_cleanup(children):
        for child in children:
            try:
                status = os.waitid(os.P_PID, child, os.WEXITED | os.WNOHANG | os.WNOWAIT)
            except ChildProcessError:
                continue
            if status is None or status.si_pid != child:
                try:
                    os.kill(child, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
            try:
                os.waitpid(child, 0)
            except ChildProcessError:
                pass

    def supervise_cleanup(child, master, verify, descendants=()):
        owned_children = (child, *descendants)

        def timeout_cleanup(_signum, _frame):
            force_cleanup(owned_children)
            raise TimeoutError("cleanup test timed out")

        previous_handler = signal.signal(signal.SIGALRM, timeout_cleanup)
        previous_alarm = signal.alarm(2)
        try:
            cleanup_owned_child(child, master)
            verify()
        finally:
            signal.alarm(0)
            force_cleanup(owned_children)
            signal.signal(signal.SIGALRM, previous_handler)
            if previous_alarm:
                signal.alarm(previous_alarm)

    def verify_cleanup(child, master, started, timeout, descendants=()):
        if timeout is not None and time.monotonic() - started > timeout:
            raise AssertionError("ignored-SIGTERM cleanup exceeded its bound")
        try:
            os.fstat(master)
        except OSError:
            pass
        else:
            raise AssertionError("PTY cleanup leaked its master descriptor")
        for owned_child in (child, *descendants):
            try:
                os.waitid(
                    os.P_PID,
                    owned_child,
                    os.WEXITED | os.WNOHANG | os.WNOWAIT,
                )
            except ChildProcessError:
                continue
            raise AssertionError("PTY cleanup child was not reaped")
        deadline = time.monotonic() + 0.5
        while True:
            try:
                os.killpg(child, 0)
            except ProcessLookupError:
                return
            except PermissionError:
                pass
            if time.monotonic() >= deadline:
                raise AssertionError("PTY cleanup left its process group running")
            time.sleep(0.01)

    def spawn_restoration_failure_group():
        master, slave = pty.openpty()
        leader_ready_read, leader_ready_write = os.pipe()
        descendant_ready_read, descendant_ready_write = os.pipe()
        release_read, release_write = os.pipe()
        child = os.fork()
        if child == 0:
            os.close(master)
            os.close(slave)
            os.close(leader_ready_read)
            os.close(descendant_ready_read)
            os.close(descendant_ready_write)
            os.close(release_write)
            os.setpgid(0, 0)
            os.write(leader_ready_write, b"leader")
            os.close(leader_ready_write)
            os.read(release_read, 1)
            os.close(release_read)
            os._exit(0)
        os.close(leader_ready_write)
        os.close(release_read)
        if os.read(leader_ready_read, 6) != b"leader":
            raise AssertionError("PTY cleanup leader failed to start")
        os.close(leader_ready_read)
        descendant = os.fork()
        if descendant == 0:
            os.close(master)
            os.close(slave)
            os.close(descendant_ready_read)
            os.close(release_write)
            os.setpgid(0, child)
            signal.signal(signal.SIGHUP, signal.SIG_IGN)
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            os.write(descendant_ready_write, b"ready")
            os.close(descendant_ready_write)
            while True:
                time.sleep(1)
        os.close(descendant_ready_write)
        if os.read(descendant_ready_read, 5) != b"ready":
            raise AssertionError("PTY cleanup descendant failed to start")
        os.close(descendant_ready_read)
        os.write(release_write, b"exit")
        os.close(release_write)
        os.close(slave)
        while child_exit_status(child) is None:
            time.sleep(0.01)
        return child, descendant, master

    child, master = pty.fork()
    if child == 0:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        os.write(1, b"ready")
        while True:
            time.sleep(1)
    if not os.read(master, 64).startswith(b"ready"):
        raise AssertionError("PTY cleanup child failed to start")
    started = time.monotonic()
    supervise_cleanup(child, master, lambda: verify_cleanup(child, master, started, 1.5))

    child, master = pty.fork()
    if child == 0:
        os._exit(0)
    while child_exit_status(child) is None:
        time.sleep(0.01)
    supervise_cleanup(child, master, lambda: verify_cleanup(child, master, 0, None))

    child, descendant, master = spawn_restoration_failure_group()
    with tempfile.TemporaryDirectory(prefix="sytui-cleanup-failure-") as directory:
        trace_path = os.path.join(directory, "events.jsonl")
        Path(trace_path).write_text(
            json.dumps({"kind": "restoration", "equal": False}) + "\n",
            encoding="utf-8",
        )
        try:
            try:
                wait_for_process_exit(
                    master,
                    child,
                    TerminalScreen(20, 24),
                    bytearray(),
                    trace_path,
                )
            except AssertionError as error:
                if "terminal mode restoration failed" not in str(error):
                    raise
            else:
                raise AssertionError("failed restoration fixture unexpectedly passed")
            if child_exit_status(child) is None:
                raise AssertionError("restoration validation reaped the process-group leader")
            descendant_status = os.waitid(
                os.P_PID,
                descendant,
                os.WEXITED | os.WNOHANG | os.WNOWAIT,
            )
            if descendant_status is not None and descendant_status.si_pid == descendant:
                raise AssertionError("restoration fixture descendant exited before cleanup")
        finally:
            started = time.monotonic()
            supervise_cleanup(
                child,
                master,
                lambda: verify_cleanup(child, master, started, 1.5, (descendant,)),
                (descendant,),
            )


def test_cleanup_capability_guard():
    original_argv = sys.argv
    had_waitid = hasattr(os, "waitid")
    original_waitid = getattr(os, "waitid", None)
    originals = []
    resource_calls = []

    def forbidden(name):
        def reject(*_args, **_kwargs):
            resource_calls.append(name)
            raise AssertionError(f"resource used before capability check: {name}")

        return reject

    for module, names in (
        (pty, ("fork", "openpty")),
        (os, ("fork", "forkpty", "openpty", "open", "pipe")),
        (subprocess, ("Popen", "run")),
        (tempfile, ("TemporaryDirectory",)),
    ):
        for name in names:
            if hasattr(module, name):
                originals.append((module, name, getattr(module, name)))
                setattr(module, name, forbidden(f"{module.__name__}.{name}"))

    os.waitid = None
    sys.argv = [original_argv[0], "node", "app", "20"]
    expected = cleanup_capability_error()
    try:
        if expected is None:
            raise AssertionError("missing waitid was not detected")
        for start in (
            main,
            lambda: test_width("node", "app", 20),
            lambda: test_physical_resize("node", "app"),
            test_child_cleanup,
        ):
            try:
                start()
            except RuntimeError as error:
                if str(error) != expected:
                    raise AssertionError(f"unstable capability failure: {error}") from error
            else:
                raise AssertionError("unsupported cleanup capability was accepted")
        if resource_calls:
            raise AssertionError(f"resource created before capability rejection: {resource_calls}")
    finally:
        sys.argv = original_argv
        if had_waitid:
            os.waitid = original_waitid
        else:
            del os.waitid
        for module, name, original in reversed(originals):
            setattr(module, name, original)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(2) from None
