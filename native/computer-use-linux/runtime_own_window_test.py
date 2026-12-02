import importlib.util
import sys
import types
import unittest
from pathlib import Path


def load_runtime():
    gi = types.ModuleType("gi")
    repository = types.ModuleType("gi.repository")
    gi.require_version = lambda *_: None
    repository.Atspi = types.SimpleNamespace(init=lambda: 0, set_timeout=lambda *_: None)
    repository.Gdk = types.SimpleNamespace()
    repository.GdkPixbuf = types.SimpleNamespace()
    gi.repository = repository
    sys.modules["gi"] = gi
    sys.modules["gi.repository"] = repository
    path = Path(__file__).with_name("runtime.py")
    spec = importlib.util.spec_from_file_location("orca_linux_runtime_own_window_test", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


runtime = load_runtime()

INPUT_TOOLS = ["click", "type_text", "press_key", "hotkey", "set_value", "paste_text", "drag", "scroll",
               "perform_secondary_action"]


class Reached(Exception):
    """Raised by the stand-in window chooser: the operation got past the own-window check."""


class FakeApp:
    def __init__(self, name, pid):
        self.name = name
        self.pid = pid


class OwnWindowTest(unittest.TestCase):
    def setUp(self):
        self.saved = {key: getattr(runtime, key) for key in
                      ("find_app", "choose_window", "name_of", "pid_of", "desktop_apps", "windows_for", "screen_rect")}
        runtime.find_app = lambda query: FakeApp(query, 5000)
        runtime.name_of = lambda node: node.name
        runtime.pid_of = lambda node: node.pid

        def reached(*_):
            raise Reached()

        runtime.choose_window = reached

    def tearDown(self):
        for key, value in self.saved.items():
            setattr(runtime, key, value)

    def operation(self, tool, app, **extra):
        return {"tool": tool, "app": app, "noScreenshot": True, **extra}

    def test_every_input_tool_aimed_at_orca_is_blocked(self):
        for name in ("Orca", "orca", "Blackfish"):
            for tool in INPUT_TOOLS:
                with self.assertRaisesRegex(RuntimeError, "appBlocked", msg=f"{tool} {name}"):
                    runtime.run_operation(self.operation(tool, name, orcaWindowsAllowed=False))

    def test_a_request_without_the_host_field_is_blocked(self):
        with self.assertRaisesRegex(RuntimeError, "appBlocked"):
            runtime.run_operation(self.operation("click", "Orca"))

    def test_the_setting_lifts_the_block(self):
        for tool in INPUT_TOOLS:
            with self.assertRaises(Reached, msg=tool):
                runtime.run_operation(self.operation(tool, "Orca", orcaWindowsAllowed=True))

    def test_other_apps_are_not_blocked(self):
        for tool in INPUT_TOOLS:
            with self.assertRaises(Reached, msg=tool):
                runtime.run_operation(self.operation(tool, "Notes", orcaWindowsAllowed=False))

    def test_password_managers_stay_blocked(self):
        def blocked(query):
            raise RuntimeError('appBlocked("1Password")')

        runtime.find_app = blocked
        with self.assertRaisesRegex(RuntimeError, "appBlocked"):
            runtime.run_operation(self.operation("click", "1Password", orcaWindowsAllowed=True))

    def test_a_helper_of_the_owning_process_is_orca(self):
        table = {900: ("electron", 800), 800: ("zsh", 700), 700: ("orca-main", 1)}
        stat = lambda pid: table.get(pid, (None, 0))
        self.assertTrue(runtime.is_orca_pid(900, own_pid=700, stat=stat))
        self.assertFalse(runtime.is_orca_pid(900, own_pid=0, stat=stat))
        self.assertFalse(runtime.is_orca_pid(900, own_pid=555, stat=stat))
        self.assertTrue(runtime.is_orca_pid(11, stat=lambda pid: ("orca", 1) if pid == 11 else (None, 0)))

    def test_ancestry_is_bounded(self):
        loop = lambda pid: ("worker", pid + 1)
        self.assertFalse(runtime.is_orca_pid(1, own_pid=999, stat=loop))

    def test_a_point_inside_an_orca_window_is_refused_even_under_another_window(self):
        rects = [runtime.Rect(100, 100, 400, 300)]
        with self.assertRaisesRegex(RuntimeError, "appBlocked"):
            runtime.reject_points_in_orca_windows([(150, 150)], {}, orca_rects=rects)
        with self.assertRaisesRegex(RuntimeError, "appBlocked"):
            runtime.reject_points_in_orca_windows([(10, 10), (499, 399)], {}, orca_rects=rects)
        runtime.reject_points_in_orca_windows([(500, 400), (99, 99)], {}, orca_rects=rects)
        runtime.reject_points_in_orca_windows([(150, 150)], {"orcaWindowsAllowed": True}, orca_rects=rects)

    def test_the_pointer_path_reads_the_orca_windows_on_screen(self):
        orca = FakeApp("Orca", 10)
        runtime.desktop_apps = lambda: [orca, FakeApp("Notes", 20)]
        runtime.windows_for = lambda app: [(0, app)]
        runtime.screen_rect = lambda node: runtime.Rect(0, 0, 300, 300) if node is orca else runtime.Rect(0, 0, 900, 900)
        with self.assertRaisesRegex(RuntimeError, "appBlocked"):
            runtime.reject_points_in_orca_windows([(50, 50)], {})
        runtime.reject_points_in_orca_windows([(400, 400)], {})


if __name__ == "__main__":
    unittest.main()
