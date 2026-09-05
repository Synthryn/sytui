export const PYTHON_BINDING_PREFLIGHT = `
import site
import sys
from pathlib import Path

try:
    import sytui
    import sytui_reconciler
except ModuleNotFoundError as error:
    if error.name == "sytui":
        print("missing-native")
    elif error.name == "sytui_reconciler":
        print("missing-reconciler")
    else:
        print("load-failed")
except BaseException:
    print("load-failed")
else:
    try:
        prefix = Path(sys.prefix).resolve()
        roots = [
            Path(path).resolve()
            for path in site.getsitepackages()
            if Path(path).resolve() == prefix or prefix in Path(path).resolve().parents
        ]
        files = [Path(sytui.__file__).resolve(), Path(sytui_reconciler.__file__).resolve()]
    except BaseException:
        print("load-failed")
    else:
        print(
            "available"
            if roots and all(any(root == path or root in path.parents for root in roots) for path in files)
            else "outside-environment"
        )
`;

export function pythonBindingPreflightReason(output) {
  const status = output.trim();
  if (status === "available") return null;
  if (status === "missing" || status === "missing-native") {
    return "Python native binding module is not installed";
  }
  if (status === "missing-reconciler") return "Python reconciler package is not installed";
  if (status === "outside-environment") {
    return "Python binding resolves outside the active environment site-packages";
  }
  return "Python binding module could not be loaded";
}
