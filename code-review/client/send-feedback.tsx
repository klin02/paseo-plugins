import type { PluginTheme } from "@getpaseo/plugin";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useContext, useMemo } from "react";
import { Text } from "react-native";

import { AgentMenu } from "./agent-menu";
import { agentsNotice, canSendTo } from "./feedback";
import type { Agents } from "./feedback";
import type { Sending } from "./feedback-sending";
import { FontSizesContext } from "./fonts";
import type { Attempts } from "./post-attempts";
import type { Questions } from "./questions";
import type { Posting } from "./review-posting";
import { sendLabel } from "./review-text";
import { TextButton } from "./text-button";

interface AgentsNoticeProps {
  agents: UseQueryResult<Agents>;
  theme: PluginTheme;
}

// Why the review can't be sent to an agent, while there's none to send it to.
function AgentsNotice({ agents, theme }: AgentsNoticeProps): ReactElement | null {
  const fonts = useContext(FontSizesContext);

  const style = useMemo(
    () => ({ flexShrink: 1, fontSize: fonts.small, color: theme.colors.foregroundMuted }),
    [theme, fonts],
  );

  return canSendTo(agents.data) ? null : (
    <Text style={style}>
      {agentsNotice({ pending: agents.isPending, error: agents.error, agents: agents.data })}
    </Text>
  );
}

interface SendFeedbackProps extends Sending {
  // Whether there's a comment pending to send an agent.
  sendable: boolean;
  posting: Posting;
  attempts: Pick<Attempts, "sending" | "isPosting">;
  // What asks before the review's posted.
  questions: Questions;
  theme: PluginTheme;
}

// Why the review can't be sent to an agent, while there's none to send it to, and Send feedback,
// which asks which agent to send it to, or whether to start a new one, or to post it to the branch's
// pull request. Closing the menu takes back what it asks.
export function SendFeedback({
  sendable,
  choice,
  button,
  onChoose,
  posting,
  attempts,
  onSend,
  questions,
  theme,
}: SendFeedbackProps): ReactElement {
  const label = sendLabel(attempts);

  return (
    <>
      {sendable ? <AgentsNotice agents={choice.agents} theme={theme} /> : null}
      <TextButton
        buttonRef={button}
        label={label}
        accessibilityLabel={label}
        look="primary"
        disabled={choice.unsendable}
        onPress={onChoose}
        theme={theme}
      />
      <AgentMenu
        shown={choice.shown}
        others={posting.sections(choice.close)}
        onChoose={onSend}
        onClose={() => {
          questions.cancel();
          choice.close();
        }}
        theme={theme}
      />
    </>
  );
}
