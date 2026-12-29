// A chat view: a streaming transcript that follows its newest message, and a composer.
// The reply source is a prop, so a test can feed chunks by hand instead of waiting on a timer.
import { type ReactElement, useEffect, useRef, useState } from "react";
import {
  Button,
  Form,
  Input,
  TextField,
  VirtualFeed,
  type VirtualFeedHandle,
} from "@synthryn/sytui";

export interface Message {
  readonly id: number;
  readonly from: "you" | "assistant";
  readonly text: string;
  readonly streaming: boolean;
}

/** Starts a reply to `prompt`: call `chunk` for each piece and `done` once. Returns a cancel function. */
export type ReplySource = (
  prompt: string,
  chunk: (text: string) => void,
  done: () => void,
) => () => void;

/** The default source: echoes the prompt back one word every 60 ms. */
export const echoReply: ReplySource = (prompt, chunk, done) => {
  const words = `You said: ${prompt}. This answer streams one word at a time.`.split(" ");
  let next = 0;
  const timer = setInterval(() => {
    const word = words[next];
    if (word === undefined) {
      clearInterval(timer);
      done();
      return;
    }
    chunk(next === 0 ? word : ` ${word}`);
    next += 1;
  }, 60);
  return () => clearInterval(timer);
};

const WELCOME: Message = { id: 0, from: "assistant", text: "Ask me something.", streaming: false };

/** Changes the message that is streaming; the others are kept as they are. */
const patchStreaming = (
  messages: readonly Message[],
  change: (message: Message) => Message,
): readonly Message[] => messages.map((message) => (message.streaming ? change(message) : message));

export function Chat({ reply = echoReply }: { readonly reply?: ReplySource }): ReactElement {
  const [messages, setMessages] = useState<readonly Message[]>([WELCOME]);
  const [draft, setDraft] = useState("");
  const [atTail, setAtTail] = useState(true);
  const feed = useRef<VirtualFeedHandle>(null);
  const cancelReply = useRef<(() => void) | null>(null);
  const busy = messages.some((message) => message.streaming);

  // A reply that is still running must not outlive the view.
  useEffect(() => () => cancelReply.current?.(), []);

  const send = (): void => {
    const prompt = draft.trim();
    if (prompt === "" || busy) return;
    setDraft("");
    setMessages((all) => [
      ...all,
      { id: all.length, from: "you", text: prompt, streaming: false },
      { id: all.length + 1, from: "assistant", text: "", streaming: true },
    ]);
    cancelReply.current = reply(
      prompt,
      (piece) =>
        setMessages((all) =>
          patchStreaming(all, (message) => ({ ...message, text: message.text + piece })),
        ),
      () =>
        setMessages((all) => patchStreaming(all, (message) => ({ ...message, streaming: false }))),
    );
  };
  const stop = (): void => {
    cancelReply.current?.();
    setMessages((all) => patchStreaming(all, (message) => ({ ...message, streaming: false })));
  };

  return (
    <div className="flex flex-col h-full w-full gap-1 p-1 bg-background text-foreground">
      <div className="flex flex-row justify-between">
        <span className="font-bold text-primary">Chat</span>
        <span className="text-muted-foreground">
          {busy ? "answering" : `${String(messages.length)} messages`}
        </span>
      </div>
      <VirtualFeed
        ref={feed}
        aria-label="Messages"
        items={messages}
        getKey={(message) => message.id}
        onTailChange={setAtTail}
        className="flex flex-col flex-1 border border-border px-1"
        renderItem={(message) => (
          <div className="flex flex-col pb-1">
            <span className={message.from === "you" ? "font-bold text-primary" : "font-bold"}>
              {message.from === "you" ? "You" : "Assistant"}
            </span>
            <span>{message.text === "" ? "..." : message.text}</span>
          </div>
        )}
      />
      {atTail ? null : (
        <Button variant="secondary" onPress={() => feed.current?.jumpToTail()}>
          Jump to latest
        </Button>
      )}
      <Form aria-label="Composer" className="flex flex-row items-center gap-1" onSubmit={send}>
        <TextField
          aria-label="Message"
          value={draft}
          onChange={setDraft}
          autoFocus
          className="flex-1 min-w-0"
        >
          <Input placeholder="Type a message and press Enter" />
        </TextField>
        {busy ? (
          <Button variant="secondary" onPress={stop}>
            Stop
          </Button>
        ) : (
          <Button type="submit" isDisabled={draft.trim() === ""}>
            Send
          </Button>
        )}
      </Form>
    </div>
  );
}
