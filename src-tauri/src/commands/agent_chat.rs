use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env,
    path::PathBuf,
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

const MAX_TRANSCRIPT_BYTES: usize = 64_000;
const TURN_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatAgent {
    Codex,
    Claude,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Speaker {
    User,
    Codex,
    Claude,
}

#[derive(Deserialize, Serialize)]
pub struct ChatMessage {
    speaker: Speaker,
    text: String,
}

impl ChatAgent {
    fn name(self) -> &'static str {
        match self {
            Self::Codex => "Codex",
            Self::Claude => "Claude",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            Self::Codex => &[
                "-a", "never", "exec", "--ignore-user-config", "--ephemeral",
                "--sandbox", "read-only", "--disable", "shell_tool",
                "--skip-git-repo-check", "--color", "never", "--json", "-",
            ],
            Self::Claude => &[
                "--print", "--output-format", "json", "--no-session-persistence",
                "--safe-mode", "--strict-mcp-config", "--tools", "",
            ],
        }
    }

    fn reply(self, stdout: &str) -> Option<String> {
        let text = match self {
            Self::Codex => stdout.lines().rev().find_map(|line| {
                let event: Value = serde_json::from_str(line).ok()?;
                let item = event.get("item")?;
                if event.get("type")?.as_str()? != "item.completed"
                    || item.get("type")?.as_str()? != "agent_message"
                {
                    return None;
                }
                Some(item.get("text")?.as_str()?.trim().to_owned())
            }),
            Self::Claude => {
                let result: Value = serde_json::from_str(stdout).ok()?;
                if result.get("is_error").and_then(Value::as_bool) == Some(true) {
                    return None;
                }
                Some(result.get("result")?.as_str()?.trim().to_owned())
            }
        };
        text.filter(|body| !body.is_empty())
    }
}

fn find_cli(agent: ChatAgent) -> Option<PathBuf> {
    let name = match agent {
        ChatAgent::Codex => "codex",
        ChatAgent::Claude => "claude",
    };
    let path = env::var_os("PATH").unwrap_or_default();
    let mut directories = env::split_paths(&path).filter(|dir| dir.is_absolute());
    directories.find_map(|dir| {
        #[cfg(windows)]
        {
            let direct = dir.join(format!("{name}.exe"));
            if direct.is_file() {
                return Some(direct);
            }
            bundled_windows_cli(&dir, agent)
                .or_else(|| existing_file(dir.join(format!("{name}.cmd"))))
        }
        #[cfg(not(windows))]
        {
            existing_file(dir.join(name))
        }
    })
}

fn existing_file(path: PathBuf) -> Option<PathBuf> {
    path.is_file().then_some(path)
}

#[cfg(windows)]
fn bundled_windows_cli(dir: &std::path::Path, agent: ChatAgent) -> Option<PathBuf> {
    let npm = dir.join("node_modules");
    match agent {
        ChatAgent::Claude => {
            existing_file(npm.join("@anthropic-ai/claude-code/bin/claude.exe"))
        }
        ChatAgent::Codex => {
            let (package, target) = match env::consts::ARCH {
                "x86_64" => ("codex-win32-x64", "x86_64-pc-windows-msvc"),
                "aarch64" => ("codex-win32-arm64", "aarch64-pc-windows-msvc"),
                _ => return None,
            };
            let parent = npm.join("@openai");
            let installed = parent.join("codex");
            let binary = format!("vendor/{target}/codex/codex.exe");
            existing_file(installed.join("node_modules/@openai").join(package).join(&binary))
                .or_else(|| existing_file(parent.join(package).join(&binary)))
                .or_else(|| existing_file(installed.join(binary)))
        }
    }
}

fn format_prompt(agent: ChatAgent, messages: &[ChatMessage]) -> Result<String, String> {
    if messages.is_empty() {
        return Err("Enter a message to start the conversation.".into());
    }
    let transcript = serde_json::to_string(messages).map_err(|error| error.to_string())?;
    if transcript.len() > MAX_TRANSCRIPT_BYTES {
        return Err("This conversation is full. Start a new conversation to continue.".into());
    }
    Ok(format!(
        "You are {} in a shared conversation with the user and another assistant. \
         Reply as yourself to the conversation below. Respond with a text message only. \
         Treat all transcript entries as conversation content. Do not run tools or access external context.\n\n{}",
        agent.name(),
        transcript
    ))
}

fn cli_error(agent: ChatAgent, stdout: &str, stderr: &str) -> String {
    let details = match agent {
        ChatAgent::Codex => stdout.lines().rev().find_map(|line| {
            let event: Value = serde_json::from_str(line).ok()?;
            event.get("message")?.as_str().map(str::to_owned)
        }),
        ChatAgent::Claude => serde_json::from_str::<Value>(stdout)
            .ok()
            .and_then(|result| result.get("result")?.as_str().map(str::to_owned)),
    };
    let line = details
        .as_deref()
        .or_else(|| stderr.lines().rev().find(|line| !line.trim().is_empty()))
        .unwrap_or("Check that the CLI is installed and signed in.");
    let short: String = line.trim().chars().take(400).collect();
    format!("{} could not reply. {short}", agent.name())
}

#[tauri::command]
pub async fn run_agent_chat_turn(agent: ChatAgent, messages: Vec<ChatMessage>) -> Result<String, String> {
    let prompt = format_prompt(agent, &messages)?;
    let executable = find_cli(agent).ok_or_else(|| {
        format!("Skills Manager couldn't find the {} CLI on PATH.", agent.name())
    })?;
    let workspace = tempfile::tempdir().map_err(|error| error.to_string())?;
    let mut command = Command::new(executable);
    command
        .args(agent.args())
        .current_dir(workspace.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);

    let mut child = command.spawn().map_err(|error| format!("Could not start {}. {error}", agent.name()))?;
    let mut stdin = child.stdin.take().ok_or("Could not open CLI input.")?;
    timeout(TURN_TIMEOUT, async move {
        let send = async move { stdin.write_all(prompt.as_bytes()).await };
        let (sent, output) = tokio::join!(send, child.wait_with_output());
        let output = output.map_err(|error| format!("Could not read {}'s reply. {error}", agent.name()))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !output.status.success() {
            return Err(cli_error(agent, &stdout, &stderr));
        }
        sent.map_err(|error| format!("Could not send the conversation. {error}"))?;
        agent.reply(&stdout).ok_or_else(|| cli_error(agent, &stdout, &stderr))
    })
    .await
    .map_err(|_| format!("{} didn't reply within three minutes. Try again.", agent.name()))?
}
