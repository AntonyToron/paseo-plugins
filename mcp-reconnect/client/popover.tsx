import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { ServerRow } from "../shared/contracts";
import { ignoredServers, subscribe, view } from "./store";
import { ago, groupServers, RESULT_SHOWN_MS } from "./summary";

export interface ReconnectPlan {
  background: { kind: string; description: string }[];
  children: { id: string; title: string; busy: boolean }[];
}

export interface PopoverActions {
  reconnect(agentId: string, workspaceId: string, withChildren: boolean): void;
  plan(agentId: string): Promise<ReconnectPlan>;
  check(agentId: string, workspaceId: string, force: boolean): void;
  ignore(name: string, ignored: boolean): void;
  signIn(agentId: string, server: string): Promise<string>;
  cancelSignIn(agentId: string, server: string): void;
}

// Set by the plugin's contribute(); the popover is registered once and outlives any one poll.
export const actions: { current: PopoverActions | null } = { current: null };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Button({
  label,
  onPress,
  theme,
  tone = "default",
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  theme: PluginTheme;
  tone?: "primary" | "default" | "quiet";
  disabled?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const { colors } = theme;
  const primary = tone === "primary";
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        paddingHorizontal: tone === "quiet" ? 6 : 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: tone === "quiet" ? 0 : 1,
        borderColor: primary ? colors.accent : colors.border,
        backgroundColor: primary ? colors.accent : hovered ? colors.surface2 : "transparent",
        opacity: disabled ? 0.5 : hovered && primary ? 0.9 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: tone === "quiet" ? "400" : "600",
          color: primary
            ? colors.accentForeground
            : tone === "quiet"
              ? colors.foregroundMuted
              : colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Row({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  const [hovered, setHovered] = useState(false);
  return (
    <View
      // @ts-expect-error react-native-web takes hover callbacks on View
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 8,
        paddingVertical: 6,
        marginHorizontal: -8,
        borderRadius: 6,
        backgroundColor: hovered ? theme.colors.surface1 : "transparent",
      }}
    >
      {children}
    </View>
  );
}

function Dot({ color }: { color: string }) {
  return <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />;
}

export function McpPopover(props: PluginButtonContentProps) {
  const agentId = props.context === "agent" ? props.agentId : null;
  const { chat, activity } = useSyncExternalStore(subscribe, () => view(agentId ?? ""));
  const ignored = useSyncExternalStore(subscribe, ignoredServers);
  const [showConnected, setShowConnected] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<ReconnectPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const theme = props.theme;
  const { colors } = theme;
  const workspaceId = props.workspaceId;

  // Opening the popover is when an up-to-date answer matters, so check unless one just ran.
  useEffect(() => {
    if (agentId) actions.current?.check(agentId, workspaceId, false);
  }, [agentId, workspaceId]);

  if (!agentId) return null;
  const groups = groupServers(chat, ignored);
  const busy = activity?.kind === "reconnecting";
  const muted = { fontSize: 12, color: colors.foregroundMuted } as const;
  const name = { fontSize: 13, color: colors.foreground } as const;
  const heading = {
    fontSize: 11,
    fontWeight: "600" as const,
    color: colors.foregroundMuted,
    letterSpacing: 0.3,
    marginTop: 4,
  };

  // A restart stops the chat's background work and leaves its child chats on their old servers,
  // so when it has either, ask which it should be rather than guessing.
  const reconnect = () => {
    setPlanError(null);
    void actions.current
      ?.plan(agentId)
      .then((found) => {
        if (!found.background.length && !found.children.length)
          actions.current?.reconnect(agentId, workspaceId, false);
        else setPlan(found);
      })
      .catch((error: unknown) => setPlanError(errorText(error)));
  };
  const confirmReconnect = (withChildren: boolean) => {
    setPlan(null);
    actions.current?.reconnect(agentId, workspaceId, withChildren);
  };
  const signIn = (server: string) => {
    setRowErrors((current) => {
      const next = { ...current };
      delete next[server];
      return next;
    });
    void actions.current
      ?.signIn(agentId, server)
      .then((url) => openExternalUrl(url))
      .catch((error: unknown) =>
        setRowErrors((current) => ({ ...current, [server]: errorText(error) })),
      );
  };
  const ignoreLink = (server: ServerRow) => (
    <Button
      label="Ignore"
      tone="quiet"
      theme={theme}
      onPress={() => actions.current?.ignore(server.name, true)}
    />
  );
  const detailLine = (text: string | null | undefined, danger = false) =>
    text ? (
      <Text style={[muted, danger && { color: colors.statusDanger }]} numberOfLines={2}>
        {text}
      </Text>
    ) : null;

  const signInRow = (server: ServerRow) => {
    const signIn_ = server.signIn;
    const error = rowErrors[server.name] ?? (signIn_?.state === "failed" ? signIn_.error : null);
    return (
      <Row key={server.name} theme={theme}>
        {signIn_?.state === "waiting" ? (
          <ActivityIndicator size={8} color={colors.accent} />
        ) : (
          <Dot color={colors.statusWarning} />
        )}
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={name}>{server.name}</Text>
          {signIn_?.state === "waiting" ? detailLine("Finish signing in in your browser…") : null}
          {signIn_?.state === "done" ? detailLine("Signed in. Reconnecting the chat…") : null}
          {detailLine(error, true)}
        </View>
        {signIn_?.state === "waiting" ? (
          <>
            {signIn_.url ? (
              <Button
                label="Open page"
                tone="quiet"
                theme={theme}
                onPress={() => void openExternalUrl(signIn_.url ?? "")}
              />
            ) : null}
            <Button
              label="Cancel"
              tone="quiet"
              theme={theme}
              onPress={() => actions.current?.cancelSignIn(agentId, server.name)}
            />
          </>
        ) : (
          <>
            {ignoreLink(server)}
            <Button
              label={error ? "Try again" : "Sign in"}
              tone="primary"
              theme={theme}
              onPress={() => signIn(server.name)}
            />
          </>
        )}
      </Row>
    );
  };

  const header = (() => {
    const provider = chat?.provider === "codex" ? "Codex" : "Claude";
    const account = chat?.account;
    const checked =
      chat?.checking || activity?.kind === "checking"
        ? "checking…"
        : chat?.checkedAt
          ? `checked ${ago(chat.checkedAt)}`
          : chat?.recordedAt
            ? `as the chat saw it ${ago(chat.recordedAt)}`
            : "not checked yet";
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 13, fontWeight: "600", color: colors.foreground }}>
            {provider} · {account?.label ?? "…"}
          </Text>
          <Text style={muted} numberOfLines={1}>
            {[account?.email, checked].filter(Boolean).join(" · ")}
          </Text>
        </View>
        {chat?.checking || activity?.kind === "checking" ? (
          <ActivityIndicator size={12} color={colors.foregroundMuted} />
        ) : (
          <Button
            label="Check"
            tone="quiet"
            theme={theme}
            disabled={busy}
            onPress={() => actions.current?.check(agentId, workspaceId, true)}
          />
        )}
        <Button
          label={busy ? "Reconnecting…" : "Reconnect"}
          theme={theme}
          disabled={busy}
          onPress={reconnect}
        />
      </View>
    );
  })();

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const planPanel = plan
    ? (() => {
        const idle = plan.children.filter((child) => !child.busy);
        const busyChildren = plan.children.filter((child) => child.busy);
        return (
          <View
            style={{
              gap: 8,
              padding: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
            }}
          >
            {plan.background.length ? (
              <Text style={muted}>
                Restarting stops{" "}
                {plural(plan.background.length, "background task", "background tasks")}:{" "}
                {plan.background.map((item) => item.description).join("; ")}.
              </Text>
            ) : null}
            {plan.children.length ? (
              <Text style={muted}>
                It has {plural(plan.children.length, "child chat", "child chats")}
                {busyChildren.length
                  ? `; ${busyChildren.map((child) => child.title).join(", ")} ${busyChildren.length === 1 ? "is" : "are"} mid-turn and would be left alone`
                  : ""}
                .
              </Text>
            ) : null}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              {idle.length ? (
                <Button
                  label={`Reconnect with ${plural(idle.length, "child chat", "child chats")}`}
                  tone="primary"
                  theme={theme}
                  onPress={() => confirmReconnect(true)}
                />
              ) : null}
              <Button
                label={idle.length ? "Just this chat" : "Reconnect anyway"}
                tone={idle.length ? "default" : "primary"}
                theme={theme}
                onPress={() => confirmReconnect(false)}
              />
              <Button label="Cancel" tone="quiet" theme={theme} onPress={() => setPlan(null)} />
            </View>
          </View>
        );
      })()
    : null;

  const notice = (() => {
    if (planError)
      return detailLine(`Couldn't look up the chat's background work: ${planError}`, true);
    if (activity?.kind === "error" && Date.now() - activity.at < RESULT_SHOWN_MS)
      return detailLine(activity.message, true);
    if (activity?.kind === "done" && activity.reopened === false)
      return detailLine(
        "Paseo didn't confirm the chat reopened within 30 seconds. Try again.",
        true,
      );
    if (
      activity?.kind === "done" &&
      activity.children &&
      Date.now() - activity.at < RESULT_SHOWN_MS
    ) {
      const { reconnected, skipped } = activity.children;
      return detailLine(
        `Reconnected with ${plural(reconnected, "child chat", "child chats")}${skipped.length ? `; left ${skipped.join(", ")} alone mid-turn` : ""}.`,
      );
    }
    if (chat?.checkError) return detailLine(`Last check failed: ${chat.checkError}`, true);
    if (chat?.reconnectQueued)
      return detailLine("Signed in. The chat reconnects when this turn ends.");
    return null;
  })();

  const nothingWrong =
    chat && !groups.needsSignIn.length && !groups.reconnectFixes.length && !groups.failed.length;

  return (
    <View style={{ padding: 14, gap: 10, width: 440, maxWidth: "100%" }}>
      {header}
      {planPanel}
      {notice}
      <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 4 }}>
        {!chat ? <Text style={muted}>Nothing recorded for this chat yet.</Text> : null}
        {nothingWrong ? <Text style={muted}>Every server this chat uses is connected.</Text> : null}

        {groups.needsSignIn.length ? (
          <>
            <Text style={heading}>NEEDS SIGN-IN · {groups.needsSignIn.length}</Text>
            <Text style={muted}>Signs in as {chat?.account.label}, then reconnects the chat.</Text>
            {groups.needsSignIn.map(signInRow)}
          </>
        ) : null}

        {groups.reconnectFixes.length ? (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", marginTop: 4 }}>
              <Text style={[heading, { flex: 1, marginTop: 0 }]}>
                RECONNECT TO USE · {groups.reconnectFixes.length}
              </Text>
              <Button
                label="Reconnect chat"
                tone="primary"
                theme={theme}
                disabled={busy}
                onPress={reconnect}
              />
            </View>
            <Text style={muted}>
              Working on the account now, but this chat still has them down.
            </Text>
            {groups.reconnectFixes.map((server) => (
              <Row key={server.name} theme={theme}>
                <Dot color={colors.statusSuccess} />
                <Text style={[name, { flex: 1 }]}>{server.name}</Text>
                {ignoreLink(server)}
              </Row>
            ))}
          </>
        ) : null}

        {groups.failed.length ? (
          <>
            <Text style={heading}>FAILED · {groups.failed.length}</Text>
            {groups.failed.map((server) => (
              <Row key={server.name} theme={theme}>
                <Dot color={colors.statusDanger} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={name}>{server.name}</Text>
                  {detailLine(server.detail)}
                </View>
                {ignoreLink(server)}
              </Row>
            ))}
          </>
        ) : null}

        {groups.starting.length ? (
          <Text style={[muted, { marginTop: 4 }]}>
            Still starting: {groups.starting.map((server) => server.name).join(", ")}
            {chat?.provider === "codex"
              ? ". Codex notes a server once it's up, from the next message on."
              : ""}
          </Text>
        ) : null}

        {groups.connected.length ? (
          <Pressable accessibilityRole="button" onPress={() => setShowConnected((shown) => !shown)}>
            <Text style={[muted, { marginTop: 6 }]}>
              {showConnected ? "▾" : "▸"} Connected · {groups.connected.length}
              {showConnected ? `: ${groups.connected.map((server) => server.name).join(", ")}` : ""}
            </Text>
          </Pressable>
        ) : null}
        {chat?.apps.length ? (
          <Text style={muted} numberOfLines={showConnected ? undefined : 1}>
            ChatGPT apps · {chat.apps.length}: {chat.apps.join(", ")}
          </Text>
        ) : null}
        {groups.ignored.length ? (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 6,
              alignItems: "center",
              marginTop: 4,
            }}
          >
            <Text style={muted}>Ignored:</Text>
            {groups.ignored.map((server) => (
              <Pressable
                key={server.name}
                accessibilityRole="button"
                accessibilityLabel={`Stop ignoring ${server.name}`}
                onPress={() => actions.current?.ignore(server.name, false)}
              >
                <Text style={[muted, { textDecorationLine: "underline" }]}>{server.name}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
