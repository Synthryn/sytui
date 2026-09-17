use std::io::Write;
use std::process::ExitCode;

const VERSION: &str = "0.1";

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod posix;

#[derive(Debug)]
enum Error {
    Usage(&'static str),
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    Unsupported,
    Detail(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Usage(message) => formatter.write_str(message),
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            Self::Unsupported => formatter.write_str(
                "secure publication requires macOS or Linux; run the local bundle command on a supported host",
            ),
            Self::Detail(message) => formatter.write_str(message),
        }
    }
}

fn write_message(stream: &mut impl Write, message: &str) {
    let _ = stream.write_all(message.as_bytes());
}

#[allow(
    clippy::disallowed_methods,
    reason = "A standalone CLI must report its result on stdout and stderr."
)]
fn run(arguments: &[String]) -> Result<(), Error> {
    match arguments {
        [command] if command == "--version" => {
            write_message(
                &mut std::io::stdout().lock(),
                &format!("sytui-secure-publish {VERSION}\n"),
            );
            Ok(())
        }
        [command, staging, destination] if command == "publish" => {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            {
                posix::publish(staging, destination, None, None).map_err(Error::Detail)
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            {
                let _ = (staging, destination);
                Err(Error::Unsupported)
            }
        }
        [
            command,
            staging,
            destination,
            source_device,
            source_inode,
            parent_device,
            parent_inode,
        ] if command == "publish" => {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            {
                let source = parse_identity(source_device, source_inode)?;
                let parent = parse_identity(parent_device, parent_inode)?;
                posix::publish(staging, destination, Some(source), Some(parent))
                    .map_err(Error::Detail)
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            {
                let _ = (
                    staging,
                    destination,
                    source_device,
                    source_inode,
                    parent_device,
                    parent_inode,
                );
                Err(Error::Unsupported)
            }
        }
        _ => Err(Error::Usage(
            "usage: sytui-secure-publish publish <staging-directory> <destination-directory>",
        )),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn parse_identity(device: &str, inode: &str) -> Result<posix::ExpectedIdentity, Error> {
    let device = device
        .parse::<u64>()
        .map_err(|_| Error::Usage("publish identity values must be unsigned integers"))?;
    let inode = inode
        .parse::<u64>()
        .map_err(|_| Error::Usage("publish identity values must be unsigned integers"))?;
    Ok(posix::ExpectedIdentity { device, inode })
}

#[allow(clippy::disallowed_methods, reason = "A standalone CLI must report failures on stderr.")]
fn main() -> ExitCode {
    let arguments = std::env::args().skip(1).collect::<Vec<_>>();
    match run(&arguments) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            let mut stderr = std::io::stderr().lock();
            write_message(&mut stderr, &format!("sytui-secure-publish: {error}\n"));
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::run;

    #[test]
    fn version_is_available_without_filesystem_access() {
        let arguments = vec![String::from("--version")];
        assert!(run(&arguments).is_ok());
    }

    #[test]
    fn malformed_commands_are_rejected() {
        let arguments = vec![String::from("publish")];
        assert!(run(&arguments).is_err());
    }
}
