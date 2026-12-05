/**
 * Director → worker bridge (Assembly Bible Phase 4, item 15, cloud
 * production).
 *
 * In cloud production there is no studio host browser: the compositor is
 * a worker job on Hermes and the phone is only a remote directing
 * interface. The phone still joins the existing director room
 * (/ws/director/:roomId, token-verified, see server/index.js), but the
 * room is bound to a cloud session (roomId === the cloud session id).
 * When a director command that only a worker can execute arrives —
 * standby, playlist-next, switch-source — this bridge forwards it to the
 * worker's control endpoint via the resolved provider. Local-only
 * commands (take, cut, select-scene, …) are not forwarded; they are for
 * the studio host, and the room relay still delivers them to any
 * connected peer as before.
 *
 * The bridge never interprets commands beyond the allow-list: the worker
 * re-validates the command before applying it.
 */
import { controlCloudWorkerJob } from "./cloudProvider.js";

export const CLOUD_DIRECTOR_COMMANDS = Object.freeze(["standby", "playlist-next", "switch-source"]);

export const isCloudDirectorCommand = (command) =>
  Boolean(command && typeof command === "object" && CLOUD_DIRECTOR_COMMANDS.includes(command.type));

const bindings = new Map(); // roomId -> { sessionId, jobId, userId }

/** Bind a director room to a running cloud session's worker job. */
export const bindDirectorRoom = (roomId, binding) => {
  if (!roomId || !binding?.jobId) return false;
  bindings.set(String(roomId), {
    sessionId: String(binding.sessionId || roomId),
    jobId: String(binding.jobId),
    userId: binding.userId == null ? null : String(binding.userId),
  });
  return true;
};

export const unbindDirectorRoom = (roomId) => bindings.delete(String(roomId));

export const getDirectorRoomBinding = (roomId) => bindings.get(String(roomId)) || null;

/**
 * Forward one cloud director command to the bound worker job. Returns
 * { forwarded: false } when the room has no cloud binding or the command
 * is not a worker command; otherwise the worker's control result.
 */
export const forwardCloudCommand = async (
  roomId,
  command,
  { controlJob = controlCloudWorkerJob } = {},
) => {
  const binding = getDirectorRoomBinding(roomId);
  if (!binding) return { forwarded: false, reason: "no-cloud-binding" };
  if (!isCloudDirectorCommand(command)) return { forwarded: false, reason: "not-a-cloud-command" };
  const result = await controlJob({ jobId: binding.jobId, command });
  return { forwarded: true, ...result };
};
