import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  beginSignIn,
  checkChatNow,
  endSignIn,
  listChats,
  planReconnect,
  reconnect,
  recordOpen,
  setIgnored,
} from "./server/mcp";
import {
  cancelSignIn,
  checkChat,
  ignoreServer,
  listChatMcp,
  reconnectChat,
  reconnectPlan,
  startSignIn,
} from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  server.handle(listChatMcp, listChats);
  server.handle(reconnectPlan, planReconnect);
  server.handle(reconnectChat, reconnect);
  server.handle(checkChat, checkChatNow);
  server.handle(ignoreServer, setIgnored);
  server.handle(startSignIn, beginSignIn);
  server.handle(cancelSignIn, endSignIn);
  const removeHook = server.addHook("agent.open.before", async ({ request }) => {
    recordOpen(request.agentId);
  });
  return () => removeHook();
}
