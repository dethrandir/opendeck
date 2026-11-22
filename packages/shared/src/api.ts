import { z } from "zod";
import { CardDefinitionSchema } from "./card.js";
import {
  BoardRowSchema,
  BotDifficultySchema,
  PlayerSideSchema,
  UserRoleSchema,
  UserStatusSchema,
} from "./common.js";
import {
  DeckDefinitionSchema,
  DeckValidationErrorSchema,
  DeckValidationResultSchema,
} from "./deck.js";
import {
  MatchActionInputSchema,
  MatchEventSchema,
  MatchObservationSchema,
} from "./match.js";
import { PackManifestSchema } from "./pack.js";

export const ApiErrorResponseSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  details: z.unknown().optional(),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export const PublicUserSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  displayName: z.string().min(1),
  role: UserRoleSchema,
  status: UserStatusSchema,
  avatarUrl: z.string().nullable().optional(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable().optional(),
});
export type PublicUser = z.infer<typeof PublicUserSchema>;

export const RoomParticipantSchema = z.object({
  userId: z.string().min(1),
  username: z.string().min(1),
  displayName: z.string().min(1),
  isBot: z.boolean().default(false),
  side: PlayerSideSchema.nullable(),
  deckId: z.string().min(1).nullable().optional(),
  ready: z.boolean().default(false),
});
export type RoomParticipant = z.infer<typeof RoomParticipantSchema>;

export const RoomStateSchema = z.object({
  code: z.string().min(1),
  hostUserId: z.string().min(1),
  mode: z.enum(["pvp", "bot"]),
  status: z.enum(["waiting", "in_match", "finished"]),
  matchId: z.string().min(1).nullable().optional(),
  p1: RoomParticipantSchema.nullable(),
  p2: RoomParticipantSchema.nullable(),
  spectators: z.array(RoomParticipantSchema).default([]),
  createdAt: z.string(),
});
export type RoomState = z.infer<typeof RoomStateSchema>;

// Auth
export const LoginRequestSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const RegisterRequestSchema = z.object({
  username: z
    .string()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/),
  displayName: z.string().min(1).max(64),
  password: z.string().min(8).max(128),
  inviteCode: z.string().min(1).optional(),
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const AuthResponseSchema = z.object({
  user: PublicUserSchema,
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const MeResponseSchema = z.object({
  user: PublicUserSchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const LogoutResponseSchema = z.object({
  ok: z.literal(true),
});
export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;

// Admin
export const AdminUsersListResponseSchema = z.object({
  users: z.array(PublicUserSchema),
});
export type AdminUsersListResponse = z.infer<typeof AdminUsersListResponseSchema>;

export const AdminUserActionResponseSchema = z.object({
  ok: z.literal(true),
  user: PublicUserSchema.optional(),
  id: z.string().min(1),
  status: z.enum(["active", "rejected", "banned"]),
});
export type AdminUserActionResponse = z.infer<typeof AdminUserActionResponseSchema>;

export const InviteCodeSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  createdBy: z.string().min(1),
  maxUses: z.number().int().min(1),
  usedCount: z.number().int().min(0),
  expiresAt: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type InviteCode = z.infer<typeof InviteCodeSchema>;

export const CreateInviteRequestSchema = z.object({
  maxUses: z.number().int().min(1).max(1000).default(1),
  expiresInHours: z.number().int().min(1).max(8760).optional(),
  code: z.string().min(4).max(32).optional(),
});
export type CreateInviteRequest = z.infer<typeof CreateInviteRequestSchema>;

export const AdminInvitesListResponseSchema = z.object({
  invites: z.array(InviteCodeSchema),
});
export type AdminInvitesListResponse = z.infer<typeof AdminInvitesListResponseSchema>;

export const AdminInviteCreateResponseSchema = z.object({
  invite: InviteCodeSchema,
});
export type AdminInviteCreateResponse = z.infer<typeof AdminInviteCreateResponseSchema>;

export const AdminInviteDeleteResponseSchema = z.object({
  ok: z.literal(true),
  id: z.string().min(1),
});
export type AdminInviteDeleteResponse = z.infer<typeof AdminInviteDeleteResponseSchema>;

export const PackReloadResponseSchema = z.object({
  packs: z.array(PackManifestSchema),
  cardCount: z.number().int().min(0),
  presetDeckCount: z.number().int().min(0),
  errors: z.array(
    z.object({
      packDir: z.string(),
      message: z.string(),
    }),
  ),
});
export type PackReloadResponse = z.infer<typeof PackReloadResponseSchema>;

// Packs
export const PacksListResponseSchema = z.object({
  packs: z.array(PackManifestSchema),
  cards: z.array(CardDefinitionSchema),
  presetDecks: z.array(DeckDefinitionSchema),
  unlockAllCards: z.boolean().default(true),
});
export type PacksListResponse = z.infer<typeof PacksListResponseSchema>;

// Decks
export const CreateDeckRequestSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  leaderCardId: z.string().min(1),
  cardIds: z.array(z.string().min(1)),
});
export type CreateDeckRequest = z.infer<typeof CreateDeckRequestSchema>;

export const UpdateDeckRequestSchema = CreateDeckRequestSchema.partial();
export type UpdateDeckRequest = z.infer<typeof UpdateDeckRequestSchema>;

export const DeckListResponseSchema = z.object({
  decks: z.array(DeckDefinitionSchema),
});
export type DeckListResponse = z.infer<typeof DeckListResponseSchema>;

export const DeckResponseSchema = z.object({
  deck: DeckDefinitionSchema,
  validation: DeckValidationResultSchema,
});
export type DeckResponse = z.infer<typeof DeckResponseSchema>;

export const DeckValidationErrorResponseSchema = z.object({
  code: z.literal("INVALID_DECK"),
  message: z.string().min(1),
  errors: z.array(DeckValidationErrorSchema),
  totalCards: z.number().int().min(0),
  totalProvision: z.number().int().min(0),
  provisionBudget: z.number().int().min(0),
  skilledUnits: z.number().int().min(0).default(0),
  skilledLimit: z.number().int().min(0).default(0),
});
export type DeckValidationErrorResponse = z.infer<
  typeof DeckValidationErrorResponseSchema
>;

export const DeleteDeckResponseSchema = z.object({
  ok: z.literal(true),
  id: z.string().min(1),
});
export type DeleteDeckResponse = z.infer<typeof DeleteDeckResponseSchema>;

// Rooms
export const CreateRoomRequestSchema = z.object({
  mode: z.enum(["pvp", "bot"]).default("pvp"),
  deckId: z.string().min(1).optional(),
  difficulty: BotDifficultySchema.default("heuristic").optional(),
});
export type CreateRoomRequest = z.infer<typeof CreateRoomRequestSchema>;

export const JoinRoomRequestSchema = z.object({
  deckId: z.string().min(1).optional(),
});
export type JoinRoomRequest = z.infer<typeof JoinRoomRequestSchema>;

export const AddBotToRoomRequestSchema = z.object({
  deckId: z.string().min(1).optional(),
  difficulty: BotDifficultySchema.default("heuristic").optional(),
});
export type AddBotToRoomRequest = z.infer<typeof AddBotToRoomRequestSchema>;

export const RoomsListResponseSchema = z.object({
  rooms: z.array(RoomStateSchema),
});
export type RoomsListResponse = z.infer<typeof RoomsListResponseSchema>;

export const RoomResponseSchema = z.object({
  room: RoomStateSchema,
});
export type RoomResponse = z.infer<typeof RoomResponseSchema>;

// Matches
export const MatchStateResponseSchema = z.object({
  observation: MatchObservationSchema,
});
export type MatchStateResponse = z.infer<typeof MatchStateResponseSchema>;

export const MatchActionRequestSchema = z.object({
  action: MatchActionInputSchema,
});
export type MatchActionRequest = z.infer<typeof MatchActionRequestSchema>;

export const MatchActionResponseSchema = z.object({
  observation: MatchObservationSchema,
  events: z.array(MatchEventSchema),
});
export type MatchActionResponse = z.infer<typeof MatchActionResponseSchema>;

// API Keys
/**
 * Declared Bot/LLM key capabilities. Every REST/WS operation performed with a
 * key must be covered by one of these scopes; keys never inherit admin rights
 * or browser-session-only management access.
 */
export const API_KEY_SCOPES = ["play", "decks", "rooms", "stats"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
export const ApiKeyScopeSchema = z.enum(API_KEY_SCOPES);

export const ApiKeyScopeDescriptionSchema = z.object({
  id: ApiKeyScopeSchema,
  label: z.string().min(1),
  description: z.string().min(1),
});
export type ApiKeyScopeDescription = z.infer<
  typeof ApiKeyScopeDescriptionSchema
>;

export const API_KEY_SCOPE_DESCRIPTIONS: ApiKeyScopeDescription[] = [
  {
    id: "play",
    label: "Play",
    description: "Read packs/assets and read or submit match turns.",
  },
  {
    id: "decks",
    label: "Decks",
    description: "List, create, update and delete the owner's decks.",
  },
  {
    id: "rooms",
    label: "Rooms",
    description: "List, create, join, leave and spectate rooms.",
  },
  {
    id: "stats",
    label: "Stats",
    description: "Read the owner's match statistics and history.",
  },
];

export const ApiKeyMetadataSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  keyPrefix: z.string().min(1),
  scopes: z.array(z.string().min(1)),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ApiKeyMetadata = z.infer<typeof ApiKeyMetadataSchema>;

export const CreateApiKeyRequestSchema = z.object({
  name: z.string().min(1).max(64),
  scopes: z
    .array(ApiKeyScopeSchema)
    .min(1, "Declare at least one scope")
    .max(API_KEY_SCOPES.length)
    .refine(
      (scopes) => new Set(scopes).size === scopes.length,
      "Scopes must be unique",
    )
    .default([...API_KEY_SCOPES]),
});
export type CreateApiKeyRequest = z.infer<typeof CreateApiKeyRequestSchema>;

export const CreateApiKeyResponseSchema = z.object({
  apiKey: ApiKeyMetadataSchema,
  plaintextKey: z.string().min(1),
});
export type CreateApiKeyResponse = z.infer<typeof CreateApiKeyResponseSchema>;

export const ListApiKeysResponseSchema = z.object({
  apiKeys: z.array(ApiKeyMetadataSchema),
});
export type ListApiKeysResponse = z.infer<typeof ListApiKeysResponseSchema>;

export const RevokeApiKeyResponseSchema = z.object({
  ok: z.literal(true),
  id: z.string().min(1),
});
export type RevokeApiKeyResponse = z.infer<typeof RevokeApiKeyResponseSchema>;

// Sandbox
export const SandboxModeSchema = z.enum(["control_both", "vs_bot"]);
export type SandboxMode = z.infer<typeof SandboxModeSchema>;

export const SandboxCreateRequestSchema = z.object({
  mode: SandboxModeSchema.default("control_both"),
  p1DeckId: z.string().min(1).optional(),
  p2DeckId: z.string().min(1).optional(),
  seed: z.string().min(1).optional(),
  skipMulligan: z.boolean().default(true),
  botStrategy: BotDifficultySchema.default("heuristic"),
});
export type SandboxCreateRequest = z.infer<typeof SandboxCreateRequestSchema>;

export const SandboxActionRequestSchema = z.object({
  side: PlayerSideSchema,
  action: MatchActionInputSchema,
});
export type SandboxActionRequest = z.infer<typeof SandboxActionRequestSchema>;

export const SandboxSpawnRequestSchema = z.object({
  side: PlayerSideSchema,
  cardId: z.string().min(1),
  zone: z.enum(["board", "hand"]).default("board"),
  row: BoardRowSchema.optional(),
});
export type SandboxSpawnRequest = z.infer<typeof SandboxSpawnRequestSchema>;

export const SandboxResetRequestSchema = z.object({
  p1DeckId: z.string().min(1).optional(),
  p2DeckId: z.string().min(1).optional(),
  seed: z.string().min(1).optional(),
  skipMulligan: z.boolean().default(true),
  botStrategy: BotDifficultySchema.optional(),
});
export type SandboxResetRequest = z.infer<typeof SandboxResetRequestSchema>;

export const SandboxLogEntrySchema = z.object({
  seq: z.number().int().min(0),
  level: z.enum(["log", "error"]),
  message: z.string(),
  cardId: z.string().optional(),
  hook: z.string().optional(),
  timestamp: z.string(),
});
export type SandboxLogEntry = z.infer<typeof SandboxLogEntrySchema>;

export const SandboxStateResponseSchema = z.object({
  matchId: z.string().min(1),
  mode: SandboxModeSchema,
  botStrategy: BotDifficultySchema.default("heuristic"),
  spawnableCardIds: z.array(z.string().min(1)).default([]),
  observations: z.object({
    p1: MatchObservationSchema,
    p2: MatchObservationSchema,
    spectator: MatchObservationSchema,
  }),
  logs: z.array(SandboxLogEntrySchema),
});
export type SandboxStateResponse = z.infer<typeof SandboxStateResponseSchema>;

export const SandboxLogsResponseSchema = z.object({
  matchId: z.string().min(1),
  logs: z.array(SandboxLogEntrySchema),
});
export type SandboxLogsResponse = z.infer<typeof SandboxLogsResponseSchema>;
