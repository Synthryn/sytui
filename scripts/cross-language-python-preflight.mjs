export const PYTHON_BINDING_PREFLIGHT = `
try:
    import sytui
except ModuleNotFoundError as error:
    print("missing" if error.name == "sytui" else "load-failed")
except BaseException:
    print("load-failed")
else:
    print("available")
`;

export function pythonBindingPreflightReason(output) {
  const status = output.trim();
  if (status === "available") return null;
  if (status === "missing") return "Python binding module is not installed";
  return "Python binding module could not be loaded";
}
