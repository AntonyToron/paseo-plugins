import type { PluginTheme } from "@getpaseo/plugin";
import {
  openExternalUrl,
  useRpc,
  type PluginButtonContentProps,
  type PluginButtonRegistration,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  listActionChats,
  listChatArtifacts,
  QUICK_ACTIONS,
  sendQuickAction,
  type ChatArtifact,
} from "../shared/actions";

const POLL_MS = 15_000;

type PullRequest = { repo: string; number: number } | null;

// The popover is registered once per chat and reads the chat's PR from here, so it stays current
// as the poll sees PRs open and merge.
const pullRequests = new Map<string, PullRequest>();

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 60) return `${Math.max(minutes, 0)}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

function Row({
  label,
  hint,
  onPress,
  theme,
  disabled = false,
}: {
  label: string;
  hint?: string | null;
  onPress: () => void;
  theme: PluginTheme;
  disabled?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 8,
        paddingVertical: 6,
        marginHorizontal: -8,
        borderRadius: 6,
        backgroundColor: hovered ? colors.surface2 : "transparent",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ flex: 1, fontSize: 13, color: colors.foreground }} numberOfLines={1}>
        {label}
      </Text>
      {hint ? <Text style={{ fontSize: 12, color: colors.foregroundMuted }}>{hint}</Text> : null}
    </Pressable>
  );
}

type SendState =
  | { state: "sending" }
  | { state: "sent" | "held" }
  | { state: "failed"; error: string };

function ActionsPopover(props: PluginButtonContentProps) {
  const agentId = props.context === "agent" ? props.agentId : null;
  const fetchArtifacts = useRpc(listChatArtifacts);
  const send = useRpc(sendQuickAction);
  const [artifacts, setArtifacts] = useState<ChatArtifact[] | null>(null);
  const [artifactsError, setArtifactsError] = useState<string | null>(null);
  const [sends, setSends] = useState<Record<string, SendState>>({});
  const theme = props.theme;
  const { colors } = theme;

  useEffect(() => {
    if (!agentId) return;
    let cancelled = false;
    fetchArtifacts({ agentId })
      .then(({ artifacts: found }) => !cancelled && setArtifacts(found))
      .catch((error: unknown) => !cancelled && setArtifactsError(String(error)));
    return () => {
      cancelled = true;
    };
  }, [agentId, fetchArtifacts]);

  if (!agentId) return null;
  const pr = pullRequests.get(agentId) ?? null;
  const heading = {
    fontSize: 11,
    fontWeight: "600" as const,
    color: colors.foregroundMuted,
    letterSpacing: 0.3,
    marginTop: 6,
  };
  const muted = { fontSize: 12, color: colors.foregroundMuted } as const;

  const run = (actionId: string) => {
    setSends((current) => ({ ...current, [actionId]: { state: "sending" } }));
    send({ agentId, actionId })
      .then(({ queued }) =>
        setSends((current) => ({ ...current, [actionId]: { state: queued ? "held" : "sent" } })),
      )
      .catch((error: unknown) =>
        setSends((current) => ({
          ...current,
          [actionId]: {
            state: "failed",
            error: error instanceof Error ? error.message : String(error),
          },
        })),
      );
  };
  const hint = (actionId: string) => {
    const sent = sends[actionId];
    if (!sent) return null;
    if (sent.state === "sending") return "Sending…";
    if (sent.state === "sent") return "Sent";
    if (sent.state === "held") return "Sends when the turn ends";
    return "Failed";
  };
  const actionRows = (needsPullRequest: boolean) =>
    QUICK_ACTIONS.filter((action) => action.needsPullRequest === needsPullRequest).map((action) => (
      <Row
        key={action.id}
        label={action.label}
        hint={hint(action.id)}
        theme={theme}
        disabled={sends[action.id]?.state === "sending"}
        onPress={() => run(action.id)}
      />
    ));
  const failures = Object.values(sends).filter(
    (sent): sent is { state: "failed"; error: string } => sent.state === "failed",
  );

  return (
    <View style={{ padding: 14, gap: 2, width: 340, maxWidth: "100%" }}>
      <Text style={[heading, { marginTop: 0 }]}>PAGES FROM THIS CHAT</Text>
      {artifactsError ? <Text style={muted}>Couldn't read them: {artifactsError}</Text> : null}
      {!artifacts && !artifactsError ? (
        <ActivityIndicator size={12} color={colors.foregroundMuted} />
      ) : null}
      {artifacts && !artifacts.length ? <Text style={muted}>None published yet.</Text> : null}
      {artifacts?.slice(0, 8).map((artifact) => (
        <Row
          key={artifact.url}
          label={artifact.title}
          hint={ago(artifact.at)}
          theme={theme}
          onPress={() => void openExternalUrl(artifact.url)}
        />
      ))}

      {pr ? (
        <>
          <Text style={heading}>PR #{pr.number}</Text>
          <Row
            label="Open on GitHub"
            theme={theme}
            onPress={() => void openExternalUrl(`https://github.com/${pr.repo}/pull/${pr.number}`)}
          />
          {actionRows(true)}
        </>
      ) : null}

      <Text style={heading}>ASK THE CHAT</Text>
      {actionRows(false)}
      {failures.map((failure) => (
        <Text key={failure.error} style={[muted, { color: colors.statusDanger }]}>
          {failure.error}
        </Text>
      ))}
    </View>
  );
}

/** An Actions pill on every open chat: its published pages, and the asks you'd otherwise type. */
export function addActionPills(client: PluginClientContext) {
  const pills = new Map<string, { workspaceId: string; registration: PluginButtonRegistration }>();
  let stopped = false;

  const reconcile = (
    chats: readonly { agentId: string; workspaceId: string; pullRequest: PullRequest }[],
  ) => {
    const seen = new Set<string>();
    for (const chat of chats) {
      seen.add(chat.agentId);
      pullRequests.set(chat.agentId, chat.pullRequest);
      const existing = pills.get(chat.agentId);
      if (existing?.workspaceId === chat.workspaceId) continue;
      existing?.registration.remove();
      const registration = client.addComposerPill({
        id: "quick-actions",
        workspaceId: chat.workspaceId,
        agentId: chat.agentId,
        button: {
          label: "Actions",
          title: "This chat's pages, and asks you'd otherwise type",
          icon: "Zap",
          behavior: { kind: "popover", Content: ActionsPopover },
        },
      });
      pills.set(chat.agentId, { workspaceId: chat.workspaceId, registration });
    }
    for (const [agentId, pill] of pills) {
      if (seen.has(agentId)) continue;
      pill.registration.remove();
      pills.delete(agentId);
      pullRequests.delete(agentId);
    }
  };

  const poll = async () => {
    try {
      const { chats } = await client.rpc(listActionChats, {});
      if (!stopped) reconcile(chats);
    } catch (error) {
      console.error("[paseo-inbox] couldn't list chats for the Actions pill", error);
    }
  };
  void poll();
  const timer = setInterval(() => void poll(), POLL_MS);

  return () => {
    stopped = true;
    clearInterval(timer);
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
  };
}
