import type { PluginTheme } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { ReactElement, ReactNode, Ref, RefObject } from "react";
import { createContext, useContext, useMemo, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import type { View } from "react-native";

import type { PullThread } from "../shared/pull-threads";
import { AgentChoosing } from "./agent-choosing";
import type { AgentChoice } from "./agent-choosing";
import { AgentMenu } from "./agent-menu";
import { IconButton } from "./icon-button";
import { oneAtATime } from "./one-at-a-time";
import { PullReadContext, PullThreadsContext } from "./pull-context";
import type { ListedThread } from "./pull-threads";
import { TextButton } from "./text-button";
import { sentAlone, threadsTo, toSend, unresolvedThreads } from "./thread-sending";
import type { ThreadsToSend } from "./thread-sending";
import { useLatest } from "./web";

// What sends threads of the pull request to an agent.
interface SendsThreads {
  // Whether some are being sent.
  sending: boolean;
  // Asks which agent to send the threads to, from a menu above the button.
  onSend: (threads: ThreadsToSend, button: RefObject<View | null>) => void;
}

// The panel's, around all that shows threads, and undefined outside it.
const SendsThreadsContext = createContext<SendsThreads | undefined>(undefined);

interface SendingToProps {
  choice: AgentChoice;
  sending: boolean;
  onSending: (send: () => Promise<void>) => Promise<void>;
  theme: PluginTheme;
  children: ReactNode;
}

const noOthers: readonly [] = [];

// Sends the threads to the agent chosen for them, and says what came of it.
function SendingTo({ choice, sending, onSending, theme, children }: SendingToProps): ReactElement {
  const toast = useToast();
  const chosen = useRef<ThreadsToSend>(undefined);
  const latest = useLatest(choice);

  const sends = useMemo<SendsThreads>(
    () => ({
      sending,
      onSend: (threads, button) => {
        chosen.current = threads;
        void latest.current.choose(button);
      },
    }),
    [sending, latest],
  );

  return (
    <SendsThreadsContext value={sends}>
      {children}
      <AgentMenu
        shown={choice.shown}
        others={noOthers}
        onChoose={(to) => {
          const { current: threads } = chosen;

          if (threads !== undefined) {
            void onSending(async () => {
              const told = await threadsTo(choice.server, threads, to);

              toast.show(told.message, { variant: told.variant });
            });
          }
        }}
        onClose={choice.close}
        theme={theme}
      />
    </SendsThreadsContext>
  );
}

interface ThreadSendingProps {
  // The workspace's ID, whose agents threads are sent to.
  workspace: string;
  theme: PluginTheme;
  // What shows the threads.
  children: ReactNode;
}

// Has the buttons in it send threads of the branch's pull request to an agent of the workspace, once
// at a time, which changes nothing of the review: its comments stay pending, and the worktree last
// reviewed is the one it was. The agents are listed only as a menu of them opens.
export function ThreadSending({ workspace, theme, children }: ThreadSendingProps): ReactElement {
  const [sending, setSending] = useState(false);
  const sends = useMemo(() => oneAtATime(setSending), []);

  return (
    <AgentChoosing
      workspace={workspace}
      sendable
      others={false}
      listsFirst={false}
      disabled={sending}
    >
      {(choice) => (
        <SendingTo choice={choice} sending={sending} onSending={sends.run} theme={theme}>
          {children}
        </SendingTo>
      )}
    </AgentChoosing>
  );
}

interface SendLookProps {
  label: string;
  buttonRef: Ref<View>;
  disabled: boolean;
  onPress: () => void;
  theme: PluginTheme;
}

function SendText({ label, ...props }: SendLookProps): ReactElement {
  return <TextButton label={label} accessibilityLabel={label} look="plain" {...props} />;
}

const styles = StyleSheet.create({ disabled: { opacity: 0.5 } });

function SendIcon({ label, disabled, ...props }: SendLookProps): ReactElement {
  return (
    <IconButton
      label={label}
      name={label}
      icon="Send"
      disabled={disabled}
      style={disabled && styles.disabled}
      {...props}
    />
  );
}

interface SendButtonProps extends Pick<SendLookProps, "label" | "theme"> {
  threads: readonly ListedThread[];
  // What it looks like: its label, or an icon.
  look: (props: SendLookProps) => ReactElement;
}

// Asks which agent to send the threads to, once the pull request's read, while there's one.
function SendButton({ label, threads, look: Look, theme }: SendButtonProps): ReactElement | null {
  const sends = useContext(SendsThreadsContext);
  const given = toSend(useContext(PullReadContext), threads);
  const button = useRef<View>(null);

  return sends === undefined || given === undefined ? null : (
    <Look
      buttonRef={button}
      label={label}
      disabled={sends.sending}
      onPress={() => {
        sends.onSend(given, button);
      }}
      theme={theme}
    />
  );
}

interface SendThreadProps {
  thread: PullThread;
  theme: PluginTheme;
}

// Sends the thread it's in to an agent, chosen as the review's is.
export function SendThread({ thread, theme }: SendThreadProps): ReactElement {
  const threads = sentAlone(useContext(PullThreadsContext), thread);

  return <SendButton label="Send to agent" threads={threads} look={SendText} theme={theme} />;
}

// The same as an icon, among those of the thread where the review lists it.
export function SendListedThread({ thread, theme }: SendThreadProps): ReactElement {
  const threads = sentAlone(useContext(PullThreadsContext), thread);

  return <SendButton label="Send to agent" threads={threads} look={SendIcon} theme={theme} />;
}

// Sends all of the pull request's threads that aren't resolved to an agent, over the review's list of
// them, while there's one.
export function SendUnresolved({ theme }: { theme: PluginTheme }): ReactElement {
  const threads = unresolvedThreads(useContext(PullThreadsContext));

  return (
    <SendButton label="Send unresolved to agent" threads={threads} look={SendText} theme={theme} />
  );
}
