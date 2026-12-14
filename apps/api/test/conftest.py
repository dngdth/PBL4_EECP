from contextlib import nullcontext

import pytest

from agent.infrastructure import policy_enforcement
from agent.infrastructure.policy_enforcement import WindowsBrowserRegistry


class FakeBrowserRegistry:
    HKEY_LOCAL_MACHINE = "HKLM"
    KEY_SET_VALUE = 2

    def __init__(self):
        self.values = {}
        self.before_write = lambda key, name, value: None

    def OpenKey(self, root, key, *, access=None):
        return nullcontext(f"{root}\\{key}")

    CreateKeyEx = OpenKey

    def QueryValueEx(self, key, name):
        try:
            return self.values[key, name]
        except KeyError:
            raise FileNotFoundError(name) from None

    def SetValueEx(self, key, name, reserved, kind, value):
        self.before_write(key, name, value)
        self.values[key, name] = (value, kind)

    def DeleteValue(self, key, name):
        self.before_write(key, name, None)
        self.values.pop((key, name), None)


@pytest.fixture(autouse=True)
def browser_registry(monkeypatch):
    """Keep Windows browser policy tests off the host registry on every platform."""
    registry = FakeBrowserRegistry()
    monkeypatch.setattr(
        policy_enforcement, "WindowsBrowserRegistry", lambda: WindowsBrowserRegistry(registry)
    )
    return registry
