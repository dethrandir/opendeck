import { z } from "zod";
import { PublicUserSchema, RoomStateSchema } from "./api.js";
import { ViewerSideSchema } from "./common.js";
import {
  MatchActionInputSchema,
  MatchEventSchema,
  MatchObservationSchema,
} from "./match.js";

export const WsAuthFrameSchema = z.object({
  type: z.literal("auth"),
  token: z.string().min(1),
});
export type WsAuthFrame = z.infer<typeof WsAuthFrameSchema>;

export const WsRoomJoinFrameSchema = z.object({
  type: z.literal("room:join"),
  roomCode: z.string().min(1),
  role: z.enum(["player", "spectator"]),
});
export type WsRoomJoinFrame = z.infer<typeof WsRoomJoinFrameSchema>;

export const WsRoomSelectDeckFrameSchema = z.object({
  type: z.literal("room:select_deck"),
  roomCode: z.string().min(1).optional(),
  deckId: z.string().min(1),
});
export type WsRoomSelectDeckFrame = z.infer<typeof WsRoomSelectDeckFrameSchema>;

export const WsRoomReadyFrameSchema = z.object({
  type: z.literal("room:ready"),
  roomCode: z.string().min(1).optional(),
  ready: z.boolean(),
});
export type WsRoomReadyFrame = z.infer<typeof WsRoomReadyFrameSchema>;

export const WsRoomLeaveFrameSchema = z.object({
  type: z.literal("room:leave"),
  roomCode: z.string().min(1).optional(),
});
export type WsRoomLeaveFrame = z.infer<typeof WsRoomLeaveFrameSchema>;

export const WsMatchActionFrameSchema = z.object({
  type: z.literal("match:action"),
  matchId: z.string().min(1),
  action: MatchActionInputSchema,
});
export type WsMatchActionFrame = z.infer<typeof WsMatchActionFrameSchema>;

export const WsMatchEmoteFrameSchema = z.object({
  type: z.literal("match:emote"),
  matchId: z.string().min(1),
  emoteId: z.string().min(1),
});
export type WsMatchEmoteFrame = z.infer<typeof WsMatchEmoteFrameSchema>;

export const WsClientFrameSchema = z.discriminatedUnion("type", [
  WsAuthFrameSchema,
  WsRoomJoinFrameSchema,
  WsRoomSelectDeckFrameSchema,
  WsRoomReadyFrameSchema,
  WsRoomLeaveFrameSchema,
  WsMatchActionFrameSchema,
  WsMatchEmoteFrameSchema,
]);
export type WsClientFrame = z.infer<typeof WsClientFrameSchema>;

export const WsAuthOkFrameSchema = z.object({
  type: z.literal("auth:ok"),
  user: PublicUserSchema,
});
export type WsAuthOkFrame = z.infer<typeof WsAuthOkFrameSchema>;

export const WsRoomUpdateFrameSchema = z.object({
  type: z.literal("room:update"),
  room: RoomStateSchema,
});
export type WsRoomUpdateFrame = z.infer<typeof WsRoomUpdateFrameSchema>;

export const WsMatchStateFrameSchema = z.object({
  type: z.literal("match:state"),
  observation: MatchObservationSchema,
});
export type WsMatchStateFrame = z.infer<typeof WsMatchStateFrameSchema>;

export const WsMatchEventsFrameSchema = z.object({
  type: z.literal("match:events"),
  matchId: z.string().min(1).optional(),
  events: z.array(MatchEventSchema),
});
export type WsMatchEventsFrame = z.infer<typeof WsMatchEventsFrameSchema>;

export const WsMatchEmoteBroadcastFrameSchema = z.object({
  type: z.literal("match:emote"),
  matchId: z.string().min(1).optional(),
  side: ViewerSideSchema,
  senderName: z.string().min(1),
  emoteId: z.string().min(1),
  timestamp: z.string(),
});
export type WsMatchEmoteBroadcastFrame = z.infer<
  typeof WsMatchEmoteBroadcastFrameSchema
>;

export const WsErrorFrameSchema = z.object({
  type: z.literal("error"),
  code: z.string().min(1),
  message: z.string().min(1),
});
export type WsErrorFrame = z.infer<typeof WsErrorFrameSchema>;

export const WsServerFrameSchema = z.discriminatedUnion("type", [
  WsAuthOkFrameSchema,
  WsRoomUpdateFrameSchema,
  WsMatchStateFrameSchema,
  WsMatchEventsFrameSchema,
  WsMatchEmoteBroadcastFrameSchema,
  WsErrorFrameSchema,
]);
export type WsServerFrame = z.infer<typeof WsServerFrameSchema>;
