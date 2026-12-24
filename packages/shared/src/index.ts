/**
 * @forge/shared — zod schemas + inferred types.
 *
 * This is the single source of API truth for FORGE (PRD Appendix A.1,
 * H.1). `apps/web` and `apps/api` are coded against these exact names in
 * parallel: change a schema and both sides together, or not at all.
 *
 * Optional fields are `.optional()`, never `.nullable()`: the API leaves an
 * unset field out of the JSON instead of sending null (the Upland schemas are
 * the documented exception). The rail registry (`./rails`) and the brief
 * (`./brief`) are re-exported at the bottom of this file.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Feature flags
// ---------------------------------------------------------------------------

export const FLAG_NAMES = [
  'csv_export',
  'contribute_bridge',
  'upland_data',
  'github_signin',
  'apps_lobby',
  'mcp_connector',
  'agent_start',
  'proposals',
  'house_spec',
  'lobby_avatars',
  'upland_ledger',
  'creator_studio',
] as const;
export type FlagName = (typeof FLAG_NAMES)[number];

export const FlagConfigSchema = z.object({
  csv_export: z.boolean(),
  contribute_bridge: z.boolean(),
  upland_data: z.boolean(),
  github_signin: z.boolean(),
  apps_lobby: z.boolean(),
  /** The FORGE connector: /mcp, its OAuth endpoints and the consent page. */
  mcp_connector: z.boolean(),
  /** FORGE starting agents through vendor APIs (start rails), with FORGE_START_RAILS. */
  agent_start: z.boolean(),
  /** Proposals: /propose, /api/proposals* and the bell's proposal notifications. */
  proposals: z.boolean(),
  /**
   * The house model: FORGE's own model drafts the task of every passed proposal
   * (ProposalDetail.house). It also needs `proposals` on, and ANTHROPIC_API_KEY
   * set on the API.
   */
  house_spec: z.boolean(),
  /** Robot avatars in the Apps lobby (in place of the orbs), and the admin's avatar editor. */
  lobby_avatars: z.boolean(),
  /**
   * The Upland Ledger gateway: /bff/ledger/* on the web, /api/ledger/* on the API, which
   * forwards an allowlist of reads (and the analytics query) to the ledger behind it.
   */
  upland_ledger: z.boolean(),
  creator_studio: z.boolean(),
});
export type FlagConfig = z.infer<typeof FlagConfigSchema>;

// ---------------------------------------------------------------------------
// Task board enums
// ---------------------------------------------------------------------------

export const SIZES = ['XS', 'S', 'M'] as const;
export type Size = (typeof SIZES)[number];

export const REWARD_CLASSES = ['none', 'R1', 'R2', 'R3', 'R4'] as const;
export type RewardClass = (typeof REWARD_CLASSES)[number];

export const TIERS = ['T0', 'T1', 'T2', 'T3'] as const;
export type Tier = (typeof TIERS)[number];

/** The floors offered when authoring a proposal task in Forge. */
export const TIER_FLOORS = ['T0', 'T1', 'T2'] as const;
export type TierFloor = (typeof TIER_FLOORS)[number];

// ---------------------------------------------------------------------------
// Length limits. Every limit on the wire counts characters as Unicode code
// points, as Python's len() and pydantic's max_length do in apps/api, not as
// UTF-16 units (zod's own .max()): an emoji is one character on both sides.
// ---------------------------------------------------------------------------

/** The characters in `text`, counted the way every limit here counts them. Use it for counters. */
export function textLength(text: string): number {
  return Array.from(text).length;
}

/** A string of `min` to `max` characters (textLength). */
function characters(min: number, max: number) {
  const message = min > 0 ? `Use ${min} to ${max} characters.` : `Use at most ${max} characters.`;
  return z.string().refine((value) => {
    const length = textLength(value);
    return length >= min && length <= max;
  }, message);
}

// ---------------------------------------------------------------------------
// Task card (the Bridge's plain-language task board — PRD Appendix I.2)
// ---------------------------------------------------------------------------

export const TaskSelectionSchema = z.object({
  beta: z.boolean(),
  reservedFor: z.string().optional(),
  restriction: z.enum(['beta_invitation_required', 'direct_assignment_other',
    'direct_assignment_incomplete', 'task_closed', 'github_required']).optional(),
});

export const TaskCardSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  civilianSummary: z.string(),
  size: z.enum(SIZES),
  rewardClass: z.enum(REWARD_CLASSES),
  tierFloor: z.enum(TIERS),
  status: z.enum(['open', 'claimed']),
  url: z.string(),
  labels: z.array(z.string()),
  selection: TaskSelectionSchema.optional(),
  claimedBy: z.string().optional(),
  leaseEndsAt: z.string().optional(),
});
export type TaskCard = z.infer<typeof TaskCardSchema>;

/** GET /api/bridge/tasks. */
export const TaskListSchema = z.object({
  tasks: z.array(TaskCardSchema),
});
export type TaskList = z.infer<typeof TaskListSchema>;

// ---------------------------------------------------------------------------
// Rails: the agents a contributor can hand a task to (Phase 4 contract §2).
// Display order: the rails FORGE starts for you, then the ones it opens.
// The copy for each lives in ./rails (RAIL_REGISTRY).
// ---------------------------------------------------------------------------

/** FORGE starts these through the vendor's API, on the contributor's account. */
export const START_RAILS = [
  'copilot',
  'jules',
  'cursor',
  'devin',
  'openhands',
  'claude-routine',
] as const;
export type StartRail = (typeof START_RAILS)[number];

/** FORGE opens these as a link (or, for Antigravity, a few steps). */
export const OPEN_RAILS = [
  'claude-code',
  'claude-cli',
  'codex',
  'vscode',
  'cursor-app',
  'antigravity',
] as const;
export type OpenRail = (typeof OPEN_RAILS)[number];

export const RAILS = [...START_RAILS, ...OPEN_RAILS] as const;
export const RailSchema = z.enum(RAILS);
export type Rail = z.infer<typeof RailSchema>;

export const RAIL_MODES = ['start', 'open'] as const;
export const RailModeSchema = z.enum(RAIL_MODES);
export type RailMode = z.infer<typeof RailModeSchema>;

/** github: one-time GitHub authorization (nothing pasted, never stored);
 * api_key: one key; devin: key + organization id; routine: fire URL + token. */
export const CREDENTIAL_KINDS = ['github', 'api_key', 'devin', 'routine'] as const;
export const CredentialKindSchema = z.enum(CREDENTIAL_KINDS);
export type CredentialKind = z.infer<typeof CredentialKindSchema>;

/** One rail's static description, as RAIL_REGISTRY holds it. */
export const RailMetaSchema = z.object({
  id: RailSchema,
  mode: RailModeSchema,
  label: z.string(),
  vendor: z.string(),
  /** One plain sentence. */
  blurb: z.string(),
  /** Plain one-time steps, in order. */
  setup: z.array(z.string()),
  /** Start rails only. */
  credential: CredentialKindSchema.optional(),
  /** Where the key comes from: start rails except copilot. */
  keyUrl: z.string().optional(),
  /** One line about cost and plan. */
  plan: z.string().optional(),
});
export type RailMeta = z.infer<typeof RailMetaSchema>;

/** A rail as GET /api/bridge/rails serves it. */
export const RailInfoSchema = RailMetaSchema.extend({
  /** Open rails: always. Start rails: flag agent_start AND the id is in FORGE_START_RAILS. */
  enabled: z.boolean(),
  /** Present only when the caller is identified. */
  savedCredential: z.boolean().optional(),
});
export type RailInfo = z.infer<typeof RailInfoSchema>;

export const RailListSchema = z.object({
  rails: z.array(RailInfoSchema),
  /** FORGE can save keys (FORGE_VAULT_KEY is set). */
  vault: z.boolean(),
});
export type RailList = z.infer<typeof RailListSchema>;

/**
 * The contributor's copy of verastd/forge-app: the GitHub fork FORGE set up (or
 * found) for them on "Get started" (Phase 7 contract §3). The page never calls
 * it a fork.
 */
export const RepoCopySchema = z.object({
  /** `owner/name` on GitHub: maya/forge-app, or another name such as maya/forge-app-1. */
  fullName: z.string(),
  /** When FORGE last brought it up to date (ISO 8601, Z). */
  syncedAt: z.string(),
});
export type RepoCopy = z.infer<typeof RepoCopySchema>;

/** GET /api/bridge/tasks/{id}: the card plus what an agent needs; `brief` is
 * personalized with the caller's login, and with their copy once FORGE knows it. */
export const TaskDetailSchema = z.object({
  task: TaskCardSchema,
  acceptanceCriteria: z.array(z.string()),
  branch: z.string(),
  brief: z.string(),
  /** Holder only: their copy, once FORGE has set it up. Absent for everyone else. */
  copy: RepoCopySchema.optional(),
  /**
   * Holder only: true when the task's branch in their copy is ahead of
   * verastd/forge-app main and no open (or merged) pull request is known for
   * the claim, so "Send for review" has something to send. Absent when FORGE
   * can't tell (no copy yet, GitHub unreachable) and for everyone else.
   */
  canSendForReview: z.boolean().optional(),
  /** Foreman-backed tasks identify the holder by verified account ID. */
  viewerHoldsClaim: z.boolean().optional(),
});
export type TaskDetail = z.infer<typeof TaskDetailSchema>;

/** GET /api/bridge/me/fork: whether the caller has a fork of verastd/forge-app. */
export const ForkStatusSchema = z.object({
  exists: z.boolean(),
  url: z.string().optional(),
});
export type ForkStatus = z.infer<typeof ForkStatusSchema>;

// ---------------------------------------------------------------------------
// "Your copy" and "Send for review" (Phase 7 contract §3): POST
// /api/bridge/copy and /api/bridge/review, called by the web server only, with
// GitHub's one-time token for that one action. The token is never logged,
// stored or echoed; the web revokes it right after.
// ---------------------------------------------------------------------------

/** POST /api/bridge/copy and POST /api/bridge/review. */
export const RepoActionRequestSchema = z.object({
  taskId: z.number().int(),
  /** The one-time GitHub token (OAuth App, scope public_repo). Never logged, never echoed. */
  token: characters(1, 4096),
});
export type RepoActionRequest = z.infer<typeof RepoActionRequestSchema>;

/** 200 from POST /api/bridge/copy. */
export const CopyResultSchema = z.object({
  /** The copy's `owner/name`. */
  fullName: z.string(),
  /** The task's branch in the copy. */
  branch: z.string(),
  /** False: the copy has changes of its own, so FORGE couldn't bring its main up to date. */
  synced: z.boolean(),
  /** True: FORGE made the branch now. False: it was already there and was left alone. */
  branchCreated: z.boolean(),
  /**
   * False only when FORGE made the branch from the copy's own main because
   * GitHub refused verastd/forge-app's latest main; true otherwise (including
   * when the branch was already there).
   */
  branchFromLatest: z.boolean(),
});
export type CopyResult = z.infer<typeof CopyResultSchema>;

/** An upstream pull request, by number and link. */
export const PullRequestRefSchema = z.object({
  number: z.number().int(),
  /** https://github.com/verastd/forge-app/pull/<number> */
  url: z.string(),
});
export type PullRequestRef = z.infer<typeof PullRequestRefSchema>;

/** 201 (created: true) or 200 (created: false, one was already open) from POST /api/bridge/review. */
export const ReviewResultSchema = z.object({
  pullRequest: PullRequestRefSchema,
  created: z.boolean(),
});
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

/**
 * Every `error` code POST /api/bridge/copy and /review answer with, besides
 * the Bridge's usual `bridge-disabled`, `unauthenticated`, `invalid_request`,
 * `task_not_found`, `not_claimed` and `body_too_large`. `github_failed` carries
 * `status`, GitHub's HTTP status; `rate_limited` carries `Retry-After`;
 * `tests_modified` and `protected_paths` carry `paths` (at most 10 repository
 * paths, plain text); `head_taken` carries `prNumber`, an open pull request
 * another account opened from the holder's branch. Review checks the diff
 * before it opens anything: `too_large` (409), `tests_modified` (409),
 * `protected_paths` (409), `checks_unavailable` (503), `head_taken` (409).
 */
export const REPO_ACTION_ERRORS = [
  'not_holder',
  'already_shipped',
  'rate_limited',
  'wrong_account',
  'copy_not_ready',
  'copy_mismatch',
  'no_copy',
  'branch_missing',
  'no_changes',
  'too_large',
  'tests_modified',
  'protected_paths',
  'checks_unavailable',
  'head_taken',
  'github_failed',
] as const;
export type RepoActionError = (typeof REPO_ACTION_ERRORS)[number];

// ---------------------------------------------------------------------------
// Dispatch (POST /api/bridge/dispatch)
// ---------------------------------------------------------------------------

/** What a contributor pastes for a start rail. Never logged, never echoed. */
export const CredentialSchema = z.object({
  key: characters(1, 4096),
  /** devin */
  orgId: characters(0, 200).optional(),
  /** claude-routine */
  routineUrl: characters(0, 500).optional(),
});
export type Credential = z.infer<typeof CredentialSchema>;

export const DispatchRequestSchema = z.object({
  taskId: z.number().int(),
  rail: RailSchema,
  credential: CredentialSchema.optional(),
  saveCredential: z.boolean().optional(),
});
export type DispatchRequest = z.infer<typeof DispatchRequestSchema>;

export const DispatchResultSchema = z.object({
  mode: RailModeSchema,
  rail: RailSchema,
  brief: z.string(),
  startedAt: z.string(),
  sessionUrl: z.string().optional(),
  sessionRef: z.string().optional(),
  credentialSaved: z.boolean().optional(),
});
export type DispatchResult = z.infer<typeof DispatchResultSchema>;

// ---------------------------------------------------------------------------
// Claim / lease (PRD Stage 3, Appendix E)
// ---------------------------------------------------------------------------

export const ClaimRequestSchema = z.object({
  taskId: z.number().int(),
  operationId: characters(1, 128).optional(),
});
export type ClaimRequest = z.infer<typeof ClaimRequestSchema>;

export const ClaimResponseSchema = z.object({
  leaseId: z.number().int().positive().optional(),
  taskId: z.number().int(),
  claimedBy: z.string(),
  leaseEndsAt: z.string(),
  leaseHours: z.number(),
});
export type ClaimResponse = z.infer<typeof ClaimResponseSchema>;

// ---------------------------------------------------------------------------
// Bridge status translator (PRD Appendix I.2), with the task's history
// ---------------------------------------------------------------------------

export const BRIDGE_STAGES = [
  'claimed',
  'agent_working',
  'ready_to_submit',
  'in_checks',
  'in_review',
  'shipping',
  'shipped',
] as const;
export const BridgeStageSchema = z.enum(BRIDGE_STAGES);
export type BridgeStage = z.infer<typeof BridgeStageSchema>;

/** What an agent may report through the connector's report_progress. */
export const PROGRESS_STAGES = ['started', 'working', 'pushed', 'pr_opened', 'blocked', 'done'] as const;
export const ProgressStageSchema = z.enum(PROGRESS_STAGES);
export type ProgressStage = z.infer<typeof ProgressStageSchema>;

export const BRIDGE_EVENT_KINDS = [
  'claimed',
  'dispatched',
  'opened',
  'progress',
  'submitted',
  'released',
  'relayed',
  // Phase 7: FORGE set up the holder's copy and the task's branch in it, and
  // FORGE opened the pull request as them ("Send for review"). Both FORGE's own.
  'copy_ready',
  'review_sent',
] as const;
export const BridgeEventKindSchema = z.enum(BRIDGE_EVENT_KINDS);
export type BridgeEventKind = z.infer<typeof BridgeEventKindSchema>;

export const BRIDGE_EVENT_SOURCES = ['forge', 'agent'] as const;
export const BridgeEventSourceSchema = z.enum(BRIDGE_EVENT_SOURCES);
export type BridgeEventSource = z.infer<typeof BridgeEventSourceSchema>;

/** One line of a task's history. An agent's `message` is untrusted: render it as text. */
export const BridgeEventSchema = z.object({
  at: z.string(),
  kind: BridgeEventKindSchema,
  source: BridgeEventSourceSchema,
  message: z.string(),
  rail: RailSchema.optional(),
  stage: ProgressStageSchema.optional(),
});
export type BridgeEvent = z.infer<typeof BridgeEventSchema>;

export const BridgeStatusSchema = z.object({
  archived: z.boolean().optional(),
  leaseId: z.number().int().positive().optional(),
  taskId: z.number().int(),
  stage: BridgeStageSchema,
  detail: z.string(),
  events: z.array(BridgeEventSchema),
  /** The lease holder's GitHub login. */
  holder: z.string().optional(),
  leaseEndsAt: z.string().optional(),
  rail: RailSchema.optional(),
  /** Holder only. */
  sessionUrl: z.string().optional(),
  prUrl: z.string().optional(),
  /** Holder only. */
  compareUrl: z.string().optional(),
  checksPassed: z.number().int().optional(),
  checksTotal: z.number().int().optional(),
  /**
   * Holder only: POST /feedback would really send the notes on (the last start
   * went to a rail that takes follow-ups, with the same saved credential).
   */
  canRelay: z.boolean().optional(),
});
export type BridgeStatus = z.infer<typeof BridgeStatusSchema>;

// ---------------------------------------------------------------------------
// Checks, feedback and submit (/api/bridge/checks|feedback|submit)
// ---------------------------------------------------------------------------

export const CHECK_RUN_STATUSES = ['queued', 'in_progress', 'completed'] as const;
export const CheckRunStatusSchema = z.enum(CHECK_RUN_STATUSES);
export type CheckRunStatus = z.infer<typeof CheckRunStatusSchema>;

export const CHECK_STATES = ['no_pr', 'pending', 'passed', 'failed'] as const;
export const CheckStateSchema = z.enum(CHECK_STATES);
export type CheckState = z.infer<typeof CheckStateSchema>;

export const CheckRunSchema = z.object({
  name: z.string(),
  status: CheckRunStatusSchema,
  /** GitHub's conclusion once completed (success, failure, ...). */
  conclusion: z.string().optional(),
  summary: z.string().optional(),
  url: z.string().optional(),
});
export type CheckRun = z.infer<typeof CheckRunSchema>;

export const CheckResultsSchema = z.object({
  taskId: z.number().int(),
  state: CheckStateSchema,
  checks: z.array(CheckRunSchema),
  notes: z.string(),
  prUrl: z.string().optional(),
  headSha: z.string().optional(),
});
export type CheckResults = z.infer<typeof CheckResultsSchema>;

export const FeedbackResponseSchema = z.object({
  relayed: z.boolean(),
  notes: z.string(),
  relayedTo: RailSchema.optional(),
});
export type FeedbackResponse = z.infer<typeof FeedbackResponseSchema>;

export const SubmitRequestSchema = z.object({
  /** https://github.com/verastd/forge-app/pull/<n> */
  prUrl: z.string(),
});
export type SubmitRequest = z.infer<typeof SubmitRequestSchema>;

// ---------------------------------------------------------------------------
// The caller's saved keys and connected agents (/api/bridge/me/*)
// ---------------------------------------------------------------------------

export const SavedCredentialSchema = z.object({
  rail: RailSchema,
  /** The last 4 characters, e.g. "…a1b2" — never the key. */
  hint: z.string(),
  savedAt: z.string(),
  lastUsedAt: z.string().optional(),
});
export type SavedCredential = z.infer<typeof SavedCredentialSchema>;

export const SavedCredentialListSchema = z.object({
  credentials: z.array(SavedCredentialSchema),
  vault: z.boolean(),
});
export type SavedCredentialList = z.infer<typeof SavedCredentialListSchema>;

export const ConnectedAgentSchema = z.object({
  id: z.string(),
  /** Older connector APIs returned task grants without this field. */
  scopes: z.array(z.string()).optional(),
  /** Self-declared by the client: untrusted, render as text. */
  clientName: z.string(),
  redirectHost: z.string(),
  connectedAt: z.string(),
  lastUsedAt: z.string().optional(),
});
export type ConnectedAgent = z.infer<typeof ConnectedAgentSchema>;

export const ConnectedAgentListSchema = z.object({
  agents: z.array(ConnectedAgentSchema),
});
export type ConnectedAgentList = z.infer<typeof ConnectedAgentListSchema>;

// ---------------------------------------------------------------------------
// OAuth consent — web server ⇄ API only (/api/oauth/authorize/*)
// ---------------------------------------------------------------------------

export const AuthorizeParamsSchema = z.object({
  responseType: z.string(),
  clientId: z.string(),
  redirectUri: z.string(),
  codeChallenge: z.string(),
  codeChallengeMethod: z.string(),
  state: z.string().optional(),
  scope: z.string().optional(),
  resource: z.string().optional(),
});
export type AuthorizeParams = z.infer<typeof AuthorizeParamsSchema>;

/** 200 from /api/oauth/authorize/check. */
export const AuthorizeCheckSchema = z.object({
  clientName: z.string(),
  redirectHost: z.string(),
  scopes: z.array(z.string()),
});
export type AuthorizeCheck = z.infer<typeof AuthorizeCheckSchema>;

/** 400 from /api/oauth/authorize/*. */
export const AuthorizeErrorSchema = z.object({
  error: z.string(),
  errorDescription: z.string().optional(),
  /** Only when it is safe to send the user back to the client. */
  redirectTo: z.string().optional(),
});
export type AuthorizeError = z.infer<typeof AuthorizeErrorSchema>;

export const AuthorizeDecisionSchema = z.object({
  redirectTo: z.string(),
});
export type AuthorizeDecision = z.infer<typeof AuthorizeDecisionSchema>;

// ---------------------------------------------------------------------------
// Proposals: the Propose floor (Phase 5 contract §2), behind the `proposals`
// flag. Robert's Rules: a member moves, another seconds, debate (with a
// unanimous-consent fast path), a vote when anyone objects, then the outcome.
// Logins, titles, pitches, comments and messages are plain text: render them
// as text. Limits apply to what members send, not to what the API answers.
// ---------------------------------------------------------------------------

/**
 * Stored states. `seconded` is momentary: seconding opens debate at once, so a
 * proposal goes `submitted` -> `debate` and its timeline records the second.
 * `lapsed`: nobody seconded in time; `withdrawn`: the mover withdrew before a
 * decision.
 */
export const PROPOSAL_STATES = [
  'submitted',
  'debate',
  'voting',
  'passed',
  'failed',
  'building',
  'shipped',
  'lapsed',
  'withdrawn',
] as const;
export const ProposalStateSchema = z.enum(PROPOSAL_STATES);
export type ProposalState = z.infer<typeof ProposalStateSchema>;

/**
 * A member whose proposal is in one of these can't move another (409
 * one_active_proposal). The floor shows them as "Needs a second", "In debate"
 * and "Voting"; every other state is decided.
 */
export const ACTIVE_PROPOSAL_STATES: readonly ProposalState[] = ['submitted', 'debate', 'voting'];

/** Every kind of line in a proposal's timeline. */
export const PROPOSAL_EVENT_KINDS = [
  'moved',
  'edited',
  'seconded',
  'consented',
  'objected',
  'commented',
  'debate_ended',
  'vote_opened',
  'voted',
  'vote_closed',
  'passed',
  'failed',
  'lapsed',
  'withdrawn',
  'task_drafted',
  'task_published',
  'shipped',
  'admin_ended_debate',
  'admin_closed_vote',
  'test_timers_on',
  'test_timers_off',
  // The floor closed while members couldn't act (`proposals` or `github_signin`
  // off), then opened again with every running deadline moved later by the time
  // it was closed.
  'floor_paused',
  'floor_resumed',
  // The house model drafted the task of a passed proposal (HouseDraft). Public;
  // its failures are not.
  'house_drafted',
] as const;
export const ProposalEventKindSchema = z.enum(PROPOSAL_EVENT_KINDS);
export type ProposalEventKind = z.infer<typeof ProposalEventKindSchema>;

export const VOTE_CHOICES = ['yes', 'no', 'abstain'] as const;
export const VoteChoiceSchema = z.enum(VOTE_CHOICES);
export type VoteChoice = z.infer<typeof VoteChoiceSchema>;

/** Where a member of the eligible set stands in debate (ProposalYou.consent). Objecting is final. */
export const CONSENT_CHOICES = ['consented', 'objected'] as const;
export const ConsentChoiceSchema = z.enum(CONSENT_CHOICES);
export type ConsentChoice = z.infer<typeof ConsentChoiceSchema>;

/**
 * The most characters (textLength) each text a member writes may have, and the
 * most acceptance criteria a draft task lists. Each needs at least one.
 */
export const PROPOSAL_LIMITS = {
  title: 100,
  /** A pitch, for everyone but an admin. */
  pitch: 4000,
  /**
   * An admin's pitch (FORGE_ADMIN_IDS on the API, `isAdmin` on the wire): the
   * operator's exception of 2026-10-10. See {@link pitchLimit}.
   */
  adminPitch: 50000,
  comment: 2000,
  /** A draft task's civilianSummary. */
  summary: 500,
  /** Acceptance criteria per draft task. */
  criteria: 10,
  /** Characters per acceptance criterion. */
  criterion: 300,
} as const;

/**
 * The most characters (textLength) a pitch may have when an admin writes it
 * (`PROPOSAL_LIMITS.adminPitch`) or anyone else does (`PROPOSAL_LIMITS.pitch`),
 * bringing a proposal or editing it. Whether the caller is an admin is the
 * API's to say (ProposalMe.isAdmin, ProposalYou.isAdmin), and the API holds
 * every pitch to it again: a page uses this for its counter and its check.
 */
export function pitchLimit(isAdmin: boolean): number {
  return isAdmin ? PROPOSAL_LIMITS.adminPitch : PROPOSAL_LIMITS.pitch;
}

/**
 * A proposal's eligible set, frozen at its second, is the members seen in the
 * last this many days, plus the mover and the seconder. Quorum is a majority of
 * it. ELIGIBLE_ACTIVITY_DAYS in apps/api models.py.
 */
export const ELIGIBLE_ACTIVITY_DAYS = 30;

/** A proposal as the floor lists it. */
export const ProposalCardSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  state: ProposalStateSchema,
  /** The mover's GitHub login. */
  mover: z.string(),
  movedAt: z.string(),
  /** The seconder's GitHub login, once seconded. */
  seconder: z.string().optional(),
  /** When the current period (lapse, debate or vote) ends. */
  deadline: z.string().optional(),
  commentCount: z.number().int(),
  objectionCount: z.number().int(),
});
export type ProposalCard = z.infer<typeof ProposalCardSchema>;

/**
 * GET /api/proposals: newest first. Every active proposal (submitted, debate,
 * voting) and the newest 100 decided ones; `?decidedBefore=<id>` pages the
 * older decided ones.
 */
export const ProposalListSchema = z.object({
  proposals: z.array(ProposalCardSchema),
  /** Test timers are on: deadlines are minutes, not days. */
  testTimers: z.boolean(),
  /** True: older decided proposals than these exist. */
  moreDecided: z.boolean().optional(),
  /** True: members can't act now (sign-in is off), so every deadline waits. */
  floorPaused: z.boolean().optional(),
});
export type ProposalList = z.infer<typeof ProposalListSchema>;

/** One comment in the public debate thread. */
export const ProposalCommentSchema = z.object({
  id: z.number().int(),
  /** The commenter's GitHub login. */
  author: z.string(),
  text: z.string(),
  at: z.string(),
});
export type ProposalComment = z.infer<typeof ProposalCommentSchema>;

/** One line of a proposal's public timeline. */
export const ProposalEventSchema = z.object({
  at: z.string(),
  kind: ProposalEventKindSchema,
  /** Who did it (a GitHub login; the admin's, for an admin action). */
  actor: z.string().optional(),
  message: z.string(),
});
export type ProposalEvent = z.infer<typeof ProposalEventSchema>;

/** The vote's count, shown only after the close. */
export const ProposalTallySchema = z.object({
  yes: z.number().int(),
  no: z.number().int(),
  abstain: z.number().int(),
  /** The size of the eligible set. */
  eligible: z.number().int(),
  /** A majority of the eligible set cast a ballot (Abstain counts). */
  quorumMet: z.boolean(),
});
export type ProposalTally = z.infer<typeof ProposalTallySchema>;

/** What the caller may do now, and where they stand. */
export const ProposalYouSchema = z.object({
  canEdit: z.boolean(),
  canWithdraw: z.boolean(),
  canSecond: z.boolean(),
  canConsent: z.boolean(),
  /** Once the caller has consented or objected. */
  consent: ConsentChoiceSchema.optional(),
  canComment: z.boolean(),
  canVote: z.boolean(),
  /** The caller's ballot, changeable until the vote closes. */
  vote: VoteChoiceSchema.optional(),
  isAdmin: z.boolean(),
});
export type ProposalYou = z.infer<typeof ProposalYouSchema>;

/**
 * The task a passed proposal becomes. It starts as the proposal's title, the
 * pitch as the summary and no criteria, so it carries no limits; an admin
 * finishes it (DraftTaskRequest) and publishes it to the Contribute board.
 */
export const DraftTaskSchema = z.object({
  title: z.string(),
  civilianSummary: z.string(),
  acceptanceCriteria: z.array(z.string()),
  size: z.enum(SIZES),
  tierFloor: z.enum(TIER_FLOORS),
  rewardClass: z.enum(REWARD_CLASSES),
  /** The Contribute task, once published. */
  taskId: z.number().int().optional(),
});
export type DraftTask = z.infer<typeof DraftTaskSchema>;

// ---------------------------------------------------------------------------
// The house model (Phase 6 contract §2), behind the `house_spec` flag: FORGE's
// own model drafts the task of every passed proposal, and an admin checks it
// before it goes on the Contribute board. A spec is model output, cleaned:
// render every string in it as text. Unlike the rest of what the API answers,
// it carries limits, because the API holds the model's output to them.
// ---------------------------------------------------------------------------

/** What the house makes of a request. */
export const HOUSE_VERDICTS = ['ready', 'needs_clarification', 'not_feasible'] as const;
export const HouseVerdictSchema = z.enum(HOUSE_VERDICTS);
export type HouseVerdict = z.infer<typeof HouseVerdictSchema>;

/** Where the house stands on one proposal. */
export const HOUSE_STATUSES = ['off', 'queued', 'running', 'done', 'failed'] as const;
export const HouseStatusSchema = z.enum(HOUSE_STATUSES);
export type HouseStatus = z.infer<typeof HouseStatusSchema>;

/** Why the house is `off`: no ANTHROPIC_API_KEY on the API, or its flag is off. */
export const HOUSE_OFF_REASONS = ['not_configured', 'switched_off'] as const;
/** Why the latest job `failed`. */
export const HOUSE_FAILURE_REASONS = [
  'refused',
  'invalid_output',
  'unavailable',
  'too_large',
  'bad_request',
  'daily_limit',
] as const;
/** Every HouseDraft.reason: the off reasons, then the failure reasons. */
export const HOUSE_REASONS = [...HOUSE_OFF_REASONS, ...HOUSE_FAILURE_REASONS] as const;
export const HouseReasonSchema = z.enum(HOUSE_REASONS);
export type HouseReason = z.infer<typeof HouseReasonSchema>;

/**
 * The most characters (textLength) each text in a house spec may have, and the
 * most entries each list may hold. Every text needs at least one character and
 * every spec at least one acceptance criterion; the other lists may be empty.
 * The title, summary and criteria limits are the draft task's (PROPOSAL_LIMITS),
 * so a spec always fits the draft it fills.
 */
export const HOUSE_SPEC_LIMITS = {
  title: PROPOSAL_LIMITS.title,
  /** civilianSummary. */
  summary: PROPOSAL_LIMITS.summary,
  /** Acceptance criteria per spec. */
  criteria: PROPOSAL_LIMITS.criteria,
  /** Characters per acceptance criterion. */
  criterion: PROPOSAL_LIMITS.criterion,
  /** Entries in scopeIn, and in scopeOut. */
  scope: 20,
  /** Characters per scope entry: a repo path or glob. */
  path: 200,
  /** Entries in risks. */
  risks: 10,
  /** Characters per risk. */
  risk: 300,
  /** Entries in questions. */
  questions: 10,
  /** Characters per question. */
  question: 300,
  verdictReason: 500,
} as const;

/**
 * What the house model writes for one passed proposal, once cleaned. Its title,
 * summary, criteria and size fill the draft task unless an admin has saved the
 * draft already; tierFloor is only a suggestion (the draft's floor stays T0).
 * The title must also show a visible character: the API's cleaner checks that,
 * as it does for Proposals, while the schemas count characters only.
 */
export const HouseSpecSchema = z.object({
  title: characters(1, HOUSE_SPEC_LIMITS.title),
  /** Plain English, for members. */
  civilianSummary: characters(1, HOUSE_SPEC_LIMITS.summary),
  /** Each one checkable by a test, a CI check or a behaviour a reviewer can see. */
  acceptanceCriteria: z
    .array(characters(1, HOUSE_SPEC_LIMITS.criterion))
    .min(1)
    .max(HOUSE_SPEC_LIMITS.criteria),
  size: z.enum(SIZES),
  /** A suggestion. */
  tierFloor: z.enum(TIER_FLOORS),
  /** Repo paths or globs the task expects to change. */
  scopeIn: z.array(characters(1, HOUSE_SPEC_LIMITS.path)).max(HOUSE_SPEC_LIMITS.scope),
  /** Repo paths or globs it must not touch. */
  scopeOut: z.array(characters(1, HOUSE_SPEC_LIMITS.path)).max(HOUSE_SPEC_LIMITS.scope),
  risks: z.array(characters(1, HOUSE_SPEC_LIMITS.risk)).max(HOUSE_SPEC_LIMITS.risks),
  /** What the mover should answer. */
  questions: z.array(characters(1, HOUSE_SPEC_LIMITS.question)).max(HOUSE_SPEC_LIMITS.questions),
  verdict: HouseVerdictSchema,
  verdictReason: characters(1, HOUSE_SPEC_LIMITS.verdictReason),
});
export type HouseSpec = z.infer<typeof HouseSpecSchema>;

/** The house's work on one proposal, as an admin sees it (ProposalDetail.house). */
export const HouseDraftSchema = z.object({
  status: HouseStatusSchema,
  /** Why it is `off` (HOUSE_OFF_REASONS), or why the latest job `failed` (HOUSE_FAILURE_REASONS). */
  reason: HouseReasonSchema.optional(),
  /** The latest spec that succeeded, kept while a new draft is queued or running. */
  spec: HouseSpecSchema.optional(),
  /** The model that wrote `spec`. */
  model: z.string().optional(),
  /** When `spec` was written (ISO 8601). */
  draftedAt: z.string().optional(),
  /** Whether `spec` filled the draft task: not when an admin had saved the draft first. */
  appliedToDraft: z.boolean().optional(),
});
export type HouseDraft = z.infer<typeof HouseDraftSchema>;

/** GET /api/proposals/{id}. */
export const ProposalDetailSchema = z.object({
  proposal: ProposalCardSchema,
  pitch: z.string(),
  /** The size of the eligible set, frozen at the second. */
  eligibleCount: z.number().int().optional(),
  /** Members of the eligible set who have consented, the mover included. */
  consentCount: z.number().int().optional(),
  /** During voting: ballots cast so far (the totals stay hidden until the close). */
  turnout: z.number().int().optional(),
  /** After the close. */
  tally: ProposalTallySchema.optional(),
  comments: z.array(ProposalCommentSchema),
  events: z.array(ProposalEventSchema),
  /** Identified callers only. */
  you: ProposalYouSchema.optional(),
  /** Admins only. */
  draft: DraftTaskSchema.optional(),
  /** Admins only, like `draft`: from the moment it passes, so also once building or shipped. */
  house: HouseDraftSchema.optional(),
  /** The Contribute task, once published. */
  taskId: z.number().int().optional(),
  /**
   * The text's revision: 1, plus 1 for every edit. A second sends the one it
   * read (SecondRequest).
   */
  revision: z.number().int().min(1),
  /** True: older comments than `comments` exist (GET .../comments?before=). */
  moreComments: z.boolean().optional(),
  /** True: members can't act now (sign-in is off), so every deadline waits. */
  floorPaused: z.boolean().optional(),
});
export type ProposalDetail = z.infer<typeof ProposalDetailSchema>;

/**
 * GET /api/proposals/{id}/comments?before=<commentId>: up to 100 comments
 * older than that one (the newest 100 without it), oldest first.
 */
export const ProposalCommentPageSchema = z.object({
  comments: z.array(ProposalCommentSchema),
  /** True: even older comments exist. */
  moreComments: z.boolean(),
});
export type ProposalCommentPage = z.infer<typeof ProposalCommentPageSchema>;

/**
 * POST /api/proposals, and PATCH /api/proposals/{id} (the mover, until seconded).
 * The wire takes a pitch up to the admin maximum; the API holds everyone who
 * isn't an admin to PROPOSAL_LIMITS.pitch ({@link pitchLimit}), refusing a longer
 * one as it refuses any pitch over its limit (400 invalid_request naming `pitch`).
 */
export const NewProposalSchema = z.object({
  title: characters(1, PROPOSAL_LIMITS.title),
  /** Plain English, plain text. */
  pitch: characters(1, PROPOSAL_LIMITS.adminPitch),
});
export type NewProposal = z.infer<typeof NewProposalSchema>;

/**
 * POST /api/proposals/{id}/second: the revision of the text the seconder read
 * (ProposalDetail.revision). Another one is 409 proposal_changed.
 */
export const SecondRequestSchema = z.object({
  revision: z.number().int().min(1),
});
export type SecondRequest = z.infer<typeof SecondRequestSchema>;

/** POST /api/proposals/{id}/consent: true consents, false objects (final). */
export const ConsentRequestSchema = z.object({
  consent: z.boolean(),
});
export type ConsentRequest = z.infer<typeof ConsentRequestSchema>;

/** POST /api/proposals/{id}/vote. */
export const VoteRequestSchema = z.object({
  choice: VoteChoiceSchema,
});
export type VoteRequest = z.infer<typeof VoteRequestSchema>;

/** POST /api/proposals/{id}/comments. */
export const CommentRequestSchema = z.object({
  text: characters(1, PROPOSAL_LIMITS.comment),
});
export type CommentRequest = z.infer<typeof CommentRequestSchema>;

/** PUT /api/proposals/{id}/admin/draft-task: a DraftTask without taskId, within the limits. */
export const DraftTaskRequestSchema = z.object({
  title: characters(1, PROPOSAL_LIMITS.title),
  civilianSummary: characters(1, PROPOSAL_LIMITS.summary),
  acceptanceCriteria: z
    .array(characters(1, PROPOSAL_LIMITS.criterion))
    .min(1)
    .max(PROPOSAL_LIMITS.criteria),
  size: z.enum(SIZES),
  tierFloor: z.enum(TIER_FLOORS),
  rewardClass: z.enum(REWARD_CLASSES),
});
export type DraftTaskRequest = z.infer<typeof DraftTaskRequestSchema>;

/** PUT /api/proposals/settings (admins): the Test timers switch. */
export const ProposalSettingsSchema = z.object({
  testTimers: z.boolean(),
});
export type ProposalSettings = z.infer<typeof ProposalSettingsSchema>;

/** GET /api/proposals/me. */
export const ProposalMeSchema = z.object({
  isAdmin: z.boolean(),
  /** The caller's proposal in an active state, if any. */
  activeProposalId: z.number().int().optional(),
  testTimers: z.boolean(),
});
export type ProposalMe = z.infer<typeof ProposalMeSchema>;

// ---------------------------------------------------------------------------
// Notifications: the in-app bell (/api/notifications*)
// ---------------------------------------------------------------------------

export const NOTIFICATION_KINDS = [
  'proposal_moved',
  'proposal_seconded',
  'your_proposal_seconded',
  'proposal_passed',
  'proposal_failed',
  'proposal_lapsed',
  'vote_opened',
  'task_published',
] as const;
export const NotificationKindSchema = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

export const NotificationSchema = z.object({
  id: z.number().int(),
  kind: NotificationKindSchema,
  message: z.string(),
  /** Where the item leads: a path on this site, such as /propose/12. */
  href: z.string(),
  at: z.string(),
  read: z.boolean(),
});
export type Notification = z.infer<typeof NotificationSchema>;

/** GET /api/notifications: the newest 30, and how many of all are unread. */
export const NotificationListSchema = z.object({
  notifications: z.array(NotificationSchema),
  unread: z.number().int(),
});
export type NotificationList = z.infer<typeof NotificationListSchema>;

/** POST /api/notifications/read: marks these, or every one when `ids` is absent. */
export const NotificationReadRequestSchema = z.object({
  ids: z.array(z.number().int()).optional(),
});
export type NotificationReadRequest = z.infer<typeof NotificationReadRequestSchema>;

// ---------------------------------------------------------------------------
// Upland data app (ledger.upland.me) — gated by the `upland_data` flag
//
// Two deliberate departures from the rest of this file, both because the wire
// really looks that way (mirror of apps/api/src/forge_api/models.py):
// - Absent values are explicit JSON nulls (`.nullable()`), not missing keys:
//   the Pydantic models declare `field: X | None = None` and FastAPI
//   serializes the None.
// - Timestamps are plain strings, not `.datetime()`: they pass through from
//   Hyperion/SQLite without a timezone suffix ("2026-09-18T12:34:56.000").
// ---------------------------------------------------------------------------

export const UPLAND_INTERVALS = ['hour', 'day', 'week'] as const;
export type UplandInterval = (typeof UPLAND_INTERVALS)[number];

export const UPLAND_PROPERTY_SORTS = ['sales', 'price'] as const;
export type UplandPropertySort = (typeof UPLAND_PROPERTY_SORTS)[number];

export const UPLAND_EXPORT_TYPES = ['actions', 'sales'] as const;
export type UplandExportType = (typeof UPLAND_EXPORT_TYPES)[number];

export const UplandActionSchema = z.object({
  globalSequence: z.number().int(),
  ts: z.string(),
  blockNum: z.number().int(),
  trxId: z.string(),
  contract: z.string(),
  actionName: z.string(),
  actionMeaning: z.string().nullable(),
  category: z.string().nullable(),
  actor: z.string().nullable(),
  propertyId: z.string().nullable(),
  priceUpx: z.number().nullable(),
  fromAccount: z.string().nullable(),
  toAccount: z.string().nullable(),
});
export type UplandAction = z.infer<typeof UplandActionSchema>;

export const UplandActionListSchema = z.object({
  items: z.array(UplandActionSchema),
  total: z.number().int(),
  hasMore: z.boolean(),
});
export type UplandActionList = z.infer<typeof UplandActionListSchema>;

export const UplandPropertySchema = z.object({
  propertyId: z.string(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  firstSeenBlock: z.number().int().nullable(),
  firstSeenTs: z.string().nullable(),
  mintPriceUpx: z.number().nullable(),
  lastSalePriceUpx: z.number().nullable(),
  lastSaleTs: z.string().nullable(),
  totalSales: z.number().int(),
  totalListings: z.number().int(),
});
export type UplandProperty = z.infer<typeof UplandPropertySchema>;

export const UplandPropertyListSchema = z.object({
  items: z.array(UplandPropertySchema),
  total: z.number().int(),
});
export type UplandPropertyList = z.infer<typeof UplandPropertyListSchema>;

export const SalesVolumeDaySchema = z.object({
  date: z.string(), // YYYY-MM-DD
  count: z.number().int(),
  volumeUpx: z.number(),
  avgPrice: z.number(),
  minPrice: z.number(),
  maxPrice: z.number(),
});
export type SalesVolumeDay = z.infer<typeof SalesVolumeDaySchema>;

export const TimeSeriesPointSchema = z.object({
  bucket: z.string(),
  count: z.number().int(),
  volume: z.number(),
});
export type TimeSeriesPoint = z.infer<typeof TimeSeriesPointSchema>;

export const PriceDistributionBucketSchema = z.object({
  range: z.string(),
  count: z.number().int(),
  avgPrice: z.number(),
});
export type PriceDistributionBucket = z.infer<typeof PriceDistributionBucketSchema>;

export const ActionDistributionEntrySchema = z.object({
  actionName: z.string(),
  actionMeaning: z.string().nullable(),
  category: z.string().nullable(),
  count: z.number().int(),
});
export type ActionDistributionEntry = z.infer<typeof ActionDistributionEntrySchema>;

export const ActiveAccountSchema = z.object({
  actor: z.string(),
  txCount: z.number().int(),
  volumeUpx: z.number(),
});
export type ActiveAccount = z.infer<typeof ActiveAccountSchema>;

export const ChainInfoSchema = z.object({
  headBlockNum: z.number().int(),
  headBlockTime: z.string(),
  chainId: z.string(),
  blocksPerDay: z.number().int(),
});
export type ChainInfo = z.infer<typeof ChainInfoSchema>;

export const UplandDateRangeSchema = z.object({
  min: z.string().nullable(),
  max: z.string().nullable(),
});
export type UplandDateRange = z.infer<typeof UplandDateRangeSchema>;

export const UplandStatsOverviewSchema = z.object({
  totalActions: z.number().int(),
  dateRange: UplandDateRangeSchema,
  byCategory: z.record(z.string(), z.number().int()),
  byType: z.array(ActionDistributionEntrySchema),
  totalProperties: z.number().int(),
});
export type UplandStatsOverview = z.infer<typeof UplandStatsOverviewSchema>;

export const UplandHealthSchema = z.object({
  status: z.literal('ok'),
  actions: z.number().int(),
  properties: z.number().int(),
  latestBlock: z.number().int().nullable(),
  gcsConfigured: z.boolean(),
});
export type UplandHealth = z.infer<typeof UplandHealthSchema>;

export const UplandEstimateSchema = z.object({
  estimatedActions: z.number().int(),
  /** "gte" means Hyperion capped the count, so the true total is higher. */
  relation: z.enum(['eq', 'gte']),
  startBlock: z.number().int(),
  endBlock: z.number().int(),
  days: z.number().int(),
});
export type UplandEstimate = z.infer<typeof UplandEstimateSchema>;

export const ScrapeRequestSchema = z.object({
  days: z.number().int().min(1).max(365).optional(),
  startBlock: z.number().int().min(1).optional(),
  endBlock: z.number().int().min(1).optional(),
  chunkBlocks: z.number().int().min(1).optional(),
});
export type ScrapeRequest = z.infer<typeof ScrapeRequestSchema>;

export const ScrapeStatusSchema = z.object({
  running: z.boolean(),
  phase: z.string(), // idle | starting | scraping | complete | cancelled | error
  currentBlock: z.number().int().nullable(),
  fetched: z.number().int(),
  totalActions: z.number().int(),
  startBlock: z.number().int().nullable(),
  endBlock: z.number().int().nullable(),
  error: z.string().nullable(),
  lastResult: z.record(z.string(), z.number()).nullable(),
});
export type ScrapeStatus = z.infer<typeof ScrapeStatusSchema>;

export const GcsSyncResultSchema = z.object({
  synced: z.boolean(),
  uploadedFiles: z.array(z.string()),
  errors: z.array(z.string()),
});
export type GcsSyncResult = z.infer<typeof GcsSyncResultSchema>;

export const GcsStatusSchema = z.object({
  configured: z.boolean(),
  running: z.boolean(),
  lastResult: GcsSyncResultSchema.nullable(),
});
export type GcsStatus = z.infer<typeof GcsStatusSchema>;

/** `/api/upland/codes` — the obfuscated-action decoder ring, keyed by chain name. */
export const ActionCodesSchema = z.record(
  z.string(),
  z.object({ meaning: z.string(), confidence: z.number(), category: z.string() }),
);
export type ActionCodes = z.infer<typeof ActionCodesSchema>;

// ---------------------------------------------------------------------------
// Contributor profile (PRD Stage 8, Appendix E.4/F)
// ---------------------------------------------------------------------------

export const ContributorProfileSchema = z.object({
  login: z.string(),
  tier: z.enum(TIERS),
  merged: z.number().int(),
  survivalRate: z.number(),
  pendingRewards: z.array(
    z.object({
      pr: z.number().int(),
      rewardClass: z.enum(REWARD_CLASSES),
      survivalEndsAt: z.string(),
    }),
  ),
  ledger: z.array(
    z.object({
      kind: z.string(),
      refPr: z.number().int().optional(),
      refIssue: z.number().int().optional(),
      points: z.number(),
      at: z.string(),
    }),
  ),
});
export type ContributorProfile = z.infer<typeof ContributorProfileSchema>;

// ---------------------------------------------------------------------------
// Lobby avatars (behind `lobby_avatars`): every member is a robot in the Apps
// lobby. Admins paint it, give it a chestplate image and pick its head from a
// library of GLB heads they upload. Uploads travel as JSON (base64), the way
// every BFF body does; the files themselves are served by their sha256.
// Mirrored in apps/api/src/forge_api/models.py.
// ---------------------------------------------------------------------------

/**
 * A member's id in the lobby (the LiveKit identity): `gh:` and their numeric
 * GitHub user id, `go:` and the id of someone signed in with Google, `dc:`
 * and the Discord id of someone signed in with Discord, or `tw:` and the
 * Twitch id of someone signed in with Twitch.
 */
export const AVATAR_MEMBER_ID = /^(?:gh:[0-9]{1,20}|go:[0-9]{1,40}|dc:[0-9]{1,25}|tw:[0-9]{1,25})$/;
/**
 * A robot an admin can dress: a member's (`gh:<id>`, `go:<id>`, `dc:<id>` or `tw:<id>`) or one of
 * the cave's helper bots (`bot:<name>`, @forge/lobby's HELPER_BOTS; the API
 * takes only the ones it lists).
 */
export const AVATAR_ROBOT_ID = /^(?:gh:[0-9]{1,20}|go:[0-9]{1,40}|dc:[0-9]{1,25}|tw:[0-9]{1,25}|bot:[a-z0-9][a-z0-9-]{0,31})$/;
/** A library head's id: lower-case letters, digits and dashes. */
export const AVATAR_HEAD_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A lower-case sha256, hex. */
export const AVATAR_SHA256 = /^[0-9a-f]{64}$/;
export const AVATAR_HEAD_NAME_MAX = 40;
/** The most a chestplate image may weigh, decoded. */
export const AVATAR_CHEST_MAX_BYTES = 1024 * 1024;
/** The widest or tallest a chestplate image may be, in pixels. */
export const AVATAR_CHEST_MAX_PIXELS = 2048;
/** The most a head may weigh, decoded: its base64 stays under a 4.5 MB request. */
export const AVATAR_HEAD_MAX_BYTES = 3 * 1024 * 1024;
export const AVATAR_CHEST_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type AvatarChestType = (typeof AVATAR_CHEST_TYPES)[number];
/** A chestplate may be a short clip instead: muted, looping. */
export const AVATAR_CHEST_VIDEO_TYPES = ['video/mp4', 'video/webm'] as const;
export type AvatarChestVideoType = (typeof AVATAR_CHEST_VIDEO_TYPES)[number];
/** Everything a chestplate may be. */
export const AVATAR_CHEST_MEDIA_TYPES = [...AVATAR_CHEST_TYPES, ...AVATAR_CHEST_VIDEO_TYPES] as const;
export type AvatarChestMediaType = (typeof AVATAR_CHEST_MEDIA_TYPES)[number];
/** The most a chestplate clip may weigh, decoded: its base64 stays under a 4.5 MB request. */
/**
 * How an uploaded chestplate (image or clip) lies over the armour: a CSS
 * mix-blend-mode, in CSS's own words and order. Absent: normal.
 */
export const AVATAR_CHEST_BLENDS = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;
export type AvatarChestBlend = (typeof AVATAR_CHEST_BLENDS)[number];
export const AVATAR_CHEST_VIDEO_MAX_BYTES = 3 * 1024 * 1024;
/** The two empties a replacing head may carry to place the shared blinking eyes. */
export const AVATAR_EYE_NODES = ['EyeL', 'EyeR'] as const;
/**
 * How a library head sits on the robot. `replace`: the robot's own head is
 * hidden, and the eyes go on the head's EyeL/EyeR (none without them).
 * `accessory`: a face accessory, worn over the robot's own head (a mask, a
 * visor, a helmet, a hat): the face screen and the blinking eyes stay where
 * they always are, and whatever the accessory puts in front of them covers
 * them.
 */
export const AVATAR_HEAD_FITS = ['replace', 'accessory', 'back'] as const;
export type AvatarHeadFit = (typeof AVATAR_HEAD_FITS)[number];

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/);

/**
 * What a robot's armour is made of: `paint` (the painted look), `chrome`
 * (mirror-bright metal) or `ice` (translucent). The shell colour tints chrome
 * and ice. Absent on an avatar: paint.
 */
export const AVATAR_FINISHES = ['paint', 'chrome', 'ice'] as const;
export type AvatarFinish = (typeof AVATAR_FINISHES)[number];

export const AvatarColorsSchema = z.object({
  /** Armour and the torso. */
  shell: hexColor,
  /** Secondary panels. */
  trim: hexColor,
  /** The chestplate's frame and the face screen's rim. */
  accent: hexColor,
  /** The eyes and the thruster (with `eyeRight`, the eye on the left as you look at the robot). */
  eye: hexColor,
  /** The eye on the right as you look at the robot (the robot's own left), when it differs; absent: `eye`. */
  eyeRight: hexColor.optional(),
});
export type AvatarColors = z.infer<typeof AvatarColorsSchema>;

/** A built-in cape on the robot's back: its outside and its lining. */
export const AvatarCapeSchema = z.object({
  outer: hexColor,
  lining: hexColor,
});
export type AvatarCape = z.infer<typeof AvatarCapeSchema>;

/** The cape as it comes: opera black, lined in crimson. */
export const AVATAR_CAPE_DEFAULT: Readonly<AvatarCape> = Object.freeze({ outer: '#111114', lining: '#9b1020' });

/** One member's robot, as an admin set it. A member with none wears their default. */
export const AvatarSchema = z.object({
  memberId: z.string().regex(AVATAR_ROBOT_ID),
  colors: AvatarColorsSchema,
  /** A library head's id; absent: the robot's own head. */
  head: z.string().regex(AVATAR_HEAD_ID).optional(),
  /** A face accessory (a head whose fit is `accessory`) worn over the head; absent: none. */
  accessory: z.string().regex(AVATAR_HEAD_ID).optional(),
  /** The chestplate image's sha256; absent: a generated emblem. */
  chest: z.string().regex(AVATAR_SHA256).optional(),
  /** What the chestplate is (an image, or a clip it plays); absent with no chestplate. */
  chestType: z.enum(AVATAR_CHEST_MEDIA_TYPES).optional(),
  /** What the armour is made of; absent: paint. */
  finish: z.enum(AVATAR_FINISHES).optional(),
  /** On its back, at most one of: a library model (a head whose fit is `back`)… */
  back: z.string().regex(AVATAR_HEAD_ID).optional(),
  /** …or the built-in cape. Absent both: nothing on its back. */
  cape: AvatarCapeSchema.optional(),
  /** How an uploaded chestplate blends over the armour (a CSS mix-blend-mode); absent: normal. */
  chestBlend: z.enum(AVATAR_CHEST_BLENDS).optional(),
  /** Its opacity, 0–1; absent: 1. */
  chestOpacity: z.number().min(0).max(1).optional(),
  updatedAt: z.string(),
});
export type Avatar = z.infer<typeof AvatarSchema>;

/** The smallest and largest a head may be scaled, and how far (metres) it or its eyes may sit from the neck. */
export const AVATAR_PLACEMENT_SCALE_MIN = 0.01;
export const AVATAR_PLACEMENT_SCALE_MAX = 10;
export const AVATAR_PLACEMENT_REACH = 1;
export const AVATAR_PLACEMENT_EYE_ANGLE = 1.2;
/** How far (radians, either way) a fitted head or accessory may be tilted, turned or slanted. */
export const AVATAR_PLACEMENT_ANGLE = 0.8;
/** The smallest and largest a fitted head's glowing eyes may be, times their own size. */
export const AVATAR_PLACEMENT_EYE_SCALE_MIN = 0.5;
export const AVATAR_PLACEMENT_EYE_SCALE_MAX = 2.5;
/** The smallest and largest a face screen may be across or down, metres. */
export const AVATAR_PLACEMENT_SCREEN_MIN = 0.01;
export const AVATAR_PLACEMENT_SCREEN_MAX = 0.6;

const placementPoint = z.tuple([
  z.number().min(-AVATAR_PLACEMENT_REACH).max(AVATAR_PLACEMENT_REACH),
  z.number().min(-AVATAR_PLACEMENT_REACH).max(AVATAR_PLACEMENT_REACH),
  z.number().min(-AVATAR_PLACEMENT_REACH).max(AVATAR_PLACEMENT_REACH),
]);

/**
 * How a library head is worn, set in the editor rather than baked into its
 * file: the file is scaled by `scale` about its own origin, then moved by
 * `offset` (metres, from the neck: +Y up, facing +Z, the robot's unscaled
 * frame). `eyes`, when set, are where a replacing head's eyes go (left, then
 * right, in that same frame), ahead of any EyeL/EyeR in the file; absent or
 * null, the file's own.
 */
export const AvatarHeadScreenSchema = z.object({
  center: placementPoint,
  size: z.tuple([
    z.number().min(AVATAR_PLACEMENT_SCREEN_MIN).max(AVATAR_PLACEMENT_SCREEN_MAX),
    z.number().min(AVATAR_PLACEMENT_SCREEN_MIN).max(AVATAR_PLACEMENT_SCREEN_MAX),
  ]),
});
export type AvatarHeadScreen = z.infer<typeof AvatarHeadScreenSchema>;

/** What may fly over a head (`placement.flyer`). */
export const AVATAR_HEAD_FLYERS = ['helicopter'] as const;
export type AvatarHeadFlyer = (typeof AVATAR_HEAD_FLYERS)[number];

/**
 * What a back model makes (`placement.emitter`), for the robot wearing it:
 * `bricks` (the Lego bot) or `machines` (the mechanic, who builds engines
 * from blueprints).
 */
export const AVATAR_HEAD_EMITTERS = ['bricks', 'machines'] as const;
export type AvatarHeadEmitter = (typeof AVATAR_HEAD_EMITTERS)[number];

/** How a back model moves on its own (`placement.motion`): `arm` bends it like an arm, bouncing around and looking at people with its tip. */
export const AVATAR_HEAD_MOTIONS = ['arm'] as const;
export type AvatarHeadMotion = (typeof AVATAR_HEAD_MOTIONS)[number];

/**
 * A talking mouth (`placement.mouth`, replacing heads): where the model's
 * mouth opening is, as fractions (0–1) of the model file's own bounding box
 * (its middle along x, y and z; its width and height along x and y), and the
 * colour of the plate that shuts it. While the wearer talks the plate drops
 * open and green blocks pour out.
 */
export const AvatarHeadMouthSchema = z.object({
  center: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]),
  size: z.tuple([z.number().min(0.01).max(1), z.number().min(0.01).max(1)]),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
});
export type AvatarHeadMouth = z.infer<typeof AvatarHeadMouthSchema>;

export const AvatarHeadPlacementSchema = z.object({
  scale: z.number().min(AVATAR_PLACEMENT_SCALE_MIN).max(AVATAR_PLACEMENT_SCALE_MAX),
  offset: placementPoint,
  eyes: z.tuple([placementPoint, placementPoint]).nullish(),
  /**
   * How the eyes are angled, radians, as [slant, turn, pitch] for the left eye and mirrored
   * for the right (−slant, −turn, pitch): slant leans their tops toward the middle, turn faces
   * them toward the middle, pitch tips them up. Absent: straight ahead, upright.
   */
  eyeAngles: z
    .tuple([
      z.number().min(-AVATAR_PLACEMENT_EYE_ANGLE).max(AVATAR_PLACEMENT_EYE_ANGLE),
      z.number().min(-AVATAR_PLACEMENT_EYE_ANGLE).max(AVATAR_PLACEMENT_EYE_ANGLE),
      z.number().min(-AVATAR_PLACEMENT_EYE_ANGLE).max(AVATAR_PLACEMENT_EYE_ANGLE),
    ])
    .nullish(),
  /**
   * How the whole fitted model is angled, radians, as [tilt, turn, slant], about `offset`
   * (applied turn, then tilt, then slant): tilt nods its top forward, turn faces it to the
   * robot's left, slant rolls it. Its `eyes` and `screen` are given unangled and go with it.
   * Absent: upright, straight ahead.
   */
  angles: z
    .tuple([
      z.number().min(-AVATAR_PLACEMENT_ANGLE).max(AVATAR_PLACEMENT_ANGLE),
      z.number().min(-AVATAR_PLACEMENT_ANGLE).max(AVATAR_PLACEMENT_ANGLE),
      z.number().min(-AVATAR_PLACEMENT_ANGLE).max(AVATAR_PLACEMENT_ANGLE),
    ])
    .nullish(),
  /** How big a replacing head's glowing eyes are, times their own size. Absent: 1. */
  eyeScale: z.number().min(AVATAR_PLACEMENT_EYE_SCALE_MIN).max(AVATAR_PLACEMENT_EYE_SCALE_MAX).nullish(),
  /**
   * A shiny black LED face screen across a replacing head's face opening:
   * its middle (head frame, metres) and its width and height. It closes an
   * open screen cavity, covers the model's own sculpted eyes, and the glowing
   * eyes sit on it. Absent: the model's own face (a face Tripo modelled).
   */
  screen: AvatarHeadScreenSchema.nullish(),
  /**
   * Something that flies over the head, forever, for whoever wears it: a
   * helicopter doing figure-8s above the model's top, a searchlight on what's
   * below. Absent: nothing.
   */
  flyer: z.enum(AVATAR_HEAD_FLYERS).nullish(),
  /**
   * What a back model makes for whoever wears it on their back: `bricks`
   * makes them the cave's brick maker, `machines` its mechanic (only a model
   * fitted for the back may have one). Absent: nothing.
   */
  emitter: z.enum(AVATAR_HEAD_EMITTERS).nullish(),
  /**
   * Where a brick- or machine-making back model's ramp is (where bricks drop
   * out, or machine parts fly out), as a fraction of the model
   * file's own bounding box along x, y and z (0–1 each), so it stays put
   * however the model is fitted. Absent: guessed, low on the model's back.
   */
  spout: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]).nullish(),
  /**
   * How a back model moves on its own, for whoever wears it: `arm` rigs it
   * as an arm when it loads (a chain of bones from where it's mounted to its
   * far end) and bends it, bouncing around and turning its tip (its camera)
   * to look at whoever is near. Back models only. Absent: it holds still.
   */
  motion: z.enum(AVATAR_HEAD_MOTIONS).nullish(),
  /**
   * A talking mouth (replacing heads only): shut while its wearer is quiet,
   * open and pouring green blocks while they talk. Absent: the mouth stays as
   * the model has it.
   */
  mouth: AvatarHeadMouthSchema.nullish(),
});
export type AvatarHeadPlacement = z.infer<typeof AvatarHeadPlacementSchema>;

/** A head worn as its file says: no scale, no move, its own eyes. */
export const AVATAR_PLACEMENT_AS_IS: Readonly<AvatarHeadPlacement> = Object.freeze({
  scale: 1,
  offset: Object.freeze([0, 0, 0]) as unknown as AvatarHeadPlacement['offset'],
});

/** A head in the library. */
export const AvatarHeadSchema = z.object({
  id: z.string().regex(AVATAR_HEAD_ID),
  name: z.string().min(1).max(AVATAR_HEAD_NAME_MAX),
  /** The GLB's sha256: where it is served from. */
  sha256: z.string().regex(AVATAR_SHA256),
  bytes: z.number().int(),
  fit: z.enum(AVATAR_HEAD_FITS),
  /** Whether it carries EyeL and EyeR, where a replacing head's eyes go. */
  eyes: z.boolean(),
  /**
   * How it is worn (AVATAR_PLACEMENT_AS_IS until an admin fits it, and from
   * an API older than fitting, which doesn't send one).
   */
  placement: AvatarHeadPlacementSchema.default(AVATAR_PLACEMENT_AS_IS),
  /**
   * The member it was made for: only they can wear it, and the editor offers
   * it to nobody else. Absent: not given to anyone yet (no one can pick it).
   */
  owner: z.string().regex(AVATAR_ROBOT_ID).optional(),
  updatedAt: z.string(),
});
export type AvatarHead = z.infer<typeof AvatarHeadSchema>;

/** `GET /api/avatars`: every customised robot and the head library. */
export const AvatarListSchema = z.object({
  avatars: z.array(AvatarSchema),
  heads: z.array(AvatarHeadSchema),
});
export type AvatarList = z.infer<typeof AvatarListSchema>;

/** `PUT /api/avatars/members/{memberId}` (admins). */
export const AvatarUpdateSchema = z.object({
  colors: AvatarColorsSchema,
  head: z.string().regex(AVATAR_HEAD_ID).optional(),
  accessory: z.string().regex(AVATAR_HEAD_ID).optional(),
  finish: z.enum(AVATAR_FINISHES).optional(),
  /** At most one of `back` and `cape` (the API refuses both). */
  back: z.string().regex(AVATAR_HEAD_ID).optional(),
  cape: AvatarCapeSchema.optional(),
  /** How an uploaded chestplate blends over the armour, and its opacity; absent: normal, 1. */
  chestBlend: z.enum(AVATAR_CHEST_BLENDS).optional(),
  chestOpacity: z.number().min(0).max(1).optional(),
});
export type AvatarUpdate = z.infer<typeof AvatarUpdateSchema>;

/** `PUT /api/avatars/members/{memberId}/chest` (admins): the image, base64. */
export const AvatarChestUploadSchema = z.object({
  contentType: z.enum(AVATAR_CHEST_MEDIA_TYPES),
  data: z.string().min(1),
});
export type AvatarChestUpload = z.infer<typeof AvatarChestUploadSchema>;

/** `PUT /api/avatars/heads/{headId}` (admins): the GLB, base64. */
export const AvatarHeadUploadSchema = z.object({
  name: z.string().min(1).max(AVATAR_HEAD_NAME_MAX),
  fit: z.enum(AVATAR_HEAD_FITS),
  data: z.string().min(1),
  /** How to wear it; absent: as the file is. */
  placement: AvatarHeadPlacementSchema.optional(),
  /** The member it is made for; absent: keeps the one it has (a new head: nobody). */
  owner: z.string().regex(AVATAR_ROBOT_ID).optional(),
});
export type AvatarHeadUpload = z.infer<typeof AvatarHeadUploadSchema>;

/** `PUT /api/avatars/heads/{headId}/placement` (admins): refit a head without sending its file again. */
export const AvatarHeadRefitSchema = z.object({
  placement: AvatarHeadPlacementSchema,
});
export type AvatarHeadRefit = z.infer<typeof AvatarHeadRefitSchema>;

/** `PUT /api/avatars/heads/{headId}/owner` (admins): give a head to a member, or to nobody (null). */
export const AvatarHeadOwnerSchema = z.object({
  owner: z.string().regex(AVATAR_ROBOT_ID).nullable(),
});
export type AvatarHeadOwner = z.infer<typeof AvatarHeadOwnerSchema>;

/** A robot an admin can dress, for the editor's list: a member, or a helper bot (its login is its name). */
export const AvatarMemberSchema = z.object({
  memberId: z.string().regex(AVATAR_ROBOT_ID),
  login: z.string(),
});
export type AvatarMember = z.infer<typeof AvatarMemberSchema>;

/** `GET /api/avatars/members` (admins). */
export const AvatarMemberListSchema = z.object({
  members: z.array(AvatarMemberSchema),
});
export type AvatarMemberList = z.infer<typeof AvatarMemberListSchema>;

/** `GET /api/avatars/me`: whether the caller may use the avatar editor (is an admin). */
export const AvatarAccessSchema = z.object({
  canEdit: z.boolean(),
});
export type AvatarAccess = z.infer<typeof AvatarAccessSchema>;

// ---------------------------------------------------------------------------
// Building bricks in the Apps lobby (behind `apps_lobby`), mirrored in
// apps/api models.py. The grid and the rules are @forge/lobby's bricks.ts
// (and apps/api services/brick_rules.py): x and z in studs from the cave's
// middle, y in plates up from the floor.
// ---------------------------------------------------------------------------

/** The shapes, in the order keys 1–9 choose them (@forge/lobby's BRICK_SHAPES). */
export const BRICK_SHAPE_IDS = [
  'brick-1x1',
  'brick-1x2',
  'brick-1x4',
  'brick-2x2',
  'brick-2x4',
  'plate-1x2',
  'plate-2x2',
  'plate-2x4',
  'slope-2x2',
] as const;
export type BrickShapeId = (typeof BRICK_SHAPE_IDS)[number];

/** The colours, in the order C steps through them (@forge/lobby's BRICK_COLORS). */
export const BRICK_COLOR_IDS = ['red', 'blue', 'yellow', 'green', 'white', 'black', 'orange', 'lime', 'azure', 'pink', 'tan', 'grey'] as const;
export type BrickColorId = (typeof BRICK_COLOR_IDS)[number];

export const BRICK_ID = /^[0-9a-f]{12}$/;
/** Grid coordinates stay well inside these (the rules keep bricks inside the cave). */
export const BRICK_COORD_MAX = 1000;

const brickCoord = z.number().int().min(-BRICK_COORD_MAX).max(BRICK_COORD_MAX);

/**
 * A brick. Placed: it sits at (x, y, z) turned `rot` quarter turns. Held:
 * `holder` has it in hand, and (x, y, z, rot) is where it was taken from
 * (where it goes back to if they let the hold lapse), or zeros when it's new.
 */
export const BrickSchema = z.object({
  id: z.string().regex(BRICK_ID),
  shape: z.enum(BRICK_SHAPE_IDS),
  color: z.enum(BRICK_COLOR_IDS),
  x: brickCoord,
  y: brickCoord,
  z: brickCoord,
  rot: z.number().int().min(0).max(3),
  holder: z.string().regex(AVATAR_MEMBER_ID).optional(),
  /** The blueprint build it came from (the whole build comes down at once); absent: made by hand. */
  build: z.string().regex(BRICK_ID).optional(),
  updatedAt: z.string(),
});
export type Brick = z.infer<typeof BrickSchema>;

/**
 * `GET /api/lobby/bricks?since=<rev>`: every brick (`full`), or only what
 * changed since `since` (changed bricks, and the ids of bricks taken away),
 * and the revision they bring you to.
 */
export const BrickListSchema = z.object({
  rev: z.number().int().min(0),
  full: z.boolean(),
  bricks: z.array(BrickSchema),
  gone: z.array(z.string().regex(BRICK_ID)),
});
export type BrickList = z.infer<typeof BrickListSchema>;

/** A write's answer: the brick as it now is (absent once removed) and the revision. */
export const BrickChangeSchema = z.object({
  rev: z.number().int().min(0),
  brick: BrickSchema.optional(),
});
export type BrickChange = z.infer<typeof BrickChangeSchema>;

/** `GET /api/lobby/bricks/me` (signed in): who you are to the bricks, and whether you make them. */
export const BrickMeSchema = z.object({
  memberId: z.string().regex(AVATAR_MEMBER_ID),
  maker: z.boolean(),
  /** An admin may take over the brick maker's powers to test them… */
  canStandIn: z.boolean(),
  /** …and has ("Be the Lego bot"). */
  standIn: z.boolean(),
});
export type BrickMe = z.infer<typeof BrickMeSchema>;

/** `PUT /api/lobby/bricks/me/stand-in` (admins): be the brick maker for testing, or stop. */
export const BrickStandInSchema = z.object({
  on: z.boolean(),
});
export type BrickStandIn = z.infer<typeof BrickStandInSchema>;

/** `PUT /api/lobby/bricks/{id}/place` (its holder): where it goes. */
export const BrickPlaceSchema = z.object({
  x: brickCoord,
  y: brickCoord,
  z: brickCoord,
  rot: z.number().int().min(0).max(3),
});
export type BrickPlace = z.infer<typeof BrickPlaceSchema>;

/** `POST /api/lobby/bricks` (the brick maker): a new brick, into their hand. */
export const BrickMakeSchema = z.object({
  shape: z.enum(BRICK_SHAPE_IDS),
  color: z.enum(BRICK_COLOR_IDS),
  /** Where it drops to on the floor, loose (out of the backpack's ramp); absent: into the maker's hand. */
  at: BrickPlaceSchema.optional(),
});
export type BrickMake = z.infer<typeof BrickMakeSchema>;


/** The most bricks one blueprint builds (@forge/lobby's BLUEPRINT_MAX). */
export const BRICK_BUILD_MAX = 1000;
export const BRICK_BUILD_NAME_MAX = 60;

/** A brick of a build: where it goes, and its colour. */
export const BrickBuildPieceSchema = z.object({
  shape: z.enum(BRICK_SHAPE_IDS),
  color: z.enum(BRICK_COLOR_IDS),
  x: brickCoord,
  y: brickCoord,
  z: brickCoord,
  rot: z.number().int().min(0).max(3),
});
export type BrickBuildPiece = z.infer<typeof BrickBuildPieceSchema>;

/**
 * `POST /api/lobby/bricks/build` (the brick maker): a blueprint built where
 * it's placed, all at once, every brick new. All of it fits or none is built.
 */
export const BrickBuildSchema = z.object({
  name: z.string().min(1).max(BRICK_BUILD_NAME_MAX),
  bricks: z.array(BrickBuildPieceSchema).min(1).max(BRICK_BUILD_MAX),
});
export type BrickBuild = z.infer<typeof BrickBuildSchema>;

/** A build's answer: how many bricks it made, and the revision. */
export const BrickBuiltSchema = z.object({
  rev: z.number().int().min(0),
  built: z.number().int().min(1),
  /** The build's id: every brick of it carries it as `build`. */
  build: z.string().regex(BRICK_ID),
});
export type BrickBuilt = z.infer<typeof BrickBuiltSchema>;

/**
 * `DELETE /api/lobby/bricks/builds/{buildId}` (the brick maker): a whole
 * blueprint build taken away at once. How many bricks went, and the revision.
 */
export const BrickTakenDownSchema = z.object({
  rev: z.number().int().min(0),
  removed: z.number().int().min(1),
});
export type BrickTakenDown = z.infer<typeof BrickTakenDownSchema>;

// ---------------------------------------------------------------------------
// Machines in the Apps lobby (behind `apps_lobby`), mirrored in apps/api
// models.py: the mechanic (the robot wearing a back model that makes
// machines) builds 3D models from a library of blueprints (binary glTF), and
// they stay in the cave for everyone. Where one may go is @forge/lobby's
// machine.ts (and apps/api services/machine_rules.py): x and z in metres from
// the cave's middle, on the floor.
// ---------------------------------------------------------------------------

export const MACHINE_ID = /^[0-9a-f]{12}$/;
export const MACHINE_NAME_MAX = 60;
/** The most a blueprint may weigh (a binary glTF, sent in chunks). */
export const MACHINE_BLUEPRINT_MAX_BYTES = 24 * 1024 * 1024;
/** One upload chunk, decoded (its base64 stays under a 4.5 MB request), and one download chunk. */
export const MACHINE_CHUNK_BYTES = 3 * 1024 * 1024;
/** The most parts a blueprint is split into. */
export const MACHINE_PARTS_MAX = 400;
/** Quarter-of-a-turn steps a machine may be turned in: 24 (15° each). */
export const MACHINE_TURNS = 24;
export const MACHINE_SCALE_MIN = 0.5;
export const MACHINE_SCALE_MAX = 2;
/** A blueprint's size along x, y and z, in its own units (the lobby scales it). */
const machineSize = z.tuple([z.number().positive().max(1e6), z.number().positive().max(1e6), z.number().positive().max(1e6)]);
const machineCoord = z.number().min(-100).max(100);
const SHA256 = /^[0-9a-f]{64}$/;

/** A blueprint in the mechanic's library. */
export const MachineBlueprintSchema = z.object({
  id: z.string().regex(MACHINE_ID),
  name: z.string().min(1).max(MACHINE_NAME_MAX),
  /** Its file (`GET /api/lobby/machines/assets/{sha256}/{n}`, MACHINE_CHUNK_BYTES at a time). */
  sha256: z.string().regex(SHA256),
  bytes: z.number().int().min(1).max(MACHINE_BLUEPRINT_MAX_BYTES),
  parts: z.number().int().min(1).max(MACHINE_PARTS_MAX),
  size: machineSize,
  uploadedBy: z.string().regex(AVATAR_MEMBER_ID),
  createdAt: z.string(),
});
export type MachineBlueprint = z.infer<typeof MachineBlueprintSchema>;

/** `GET /api/lobby/machines/blueprints`: the library, newest first. */
export const MachineBlueprintListSchema = z.object({
  blueprints: z.array(MachineBlueprintSchema),
});
export type MachineBlueprintList = z.infer<typeof MachineBlueprintListSchema>;

/**
 * `POST /api/lobby/machines/blueprints` (the mechanic): starts an upload. The
 * file then goes up in MACHINE_CHUNK_BYTES chunks and is checked whole
 * (its length and sha256 must match) when it's finished.
 */
export const MachineUploadStartSchema = z.object({
  name: z.string().min(1).max(MACHINE_NAME_MAX),
  bytes: z.number().int().min(1).max(MACHINE_BLUEPRINT_MAX_BYTES),
  sha256: z.string().regex(SHA256),
  parts: z.number().int().min(1).max(MACHINE_PARTS_MAX),
  size: machineSize,
});
export type MachineUploadStart = z.infer<typeof MachineUploadStartSchema>;

/** An upload's id, and how many chunks of what size it takes. */
export const MachineUploadSchema = z.object({
  id: z.string().regex(MACHINE_ID),
  chunkBytes: z.number().int().min(1),
  chunks: z.number().int().min(1),
});
export type MachineUpload = z.infer<typeof MachineUploadSchema>;

/** `PUT /api/lobby/machines/blueprints/{id}/chunks/{n}`: one chunk, base64. */
export const MachineChunkSchema = z.object({
  data: z.string().min(1),
});
export type MachineChunk = z.infer<typeof MachineChunkSchema>;

/** A machine in the cave: a blueprint built at (x, z), turned `turn` × 15°, `scale` times its usual size. */
export const MachineSchema = z.object({
  id: z.string().regex(MACHINE_ID),
  blueprint: z.string().regex(MACHINE_ID),
  name: z.string().min(1).max(MACHINE_NAME_MAX),
  sha256: z.string().regex(SHA256),
  bytes: z.number().int().min(1).max(MACHINE_BLUEPRINT_MAX_BYTES),
  parts: z.number().int().min(1).max(MACHINE_PARTS_MAX),
  size: machineSize,
  x: machineCoord,
  z: machineCoord,
  turn: z.number().int().min(0).max(MACHINE_TURNS - 1),
  scale: z.number().min(MACHINE_SCALE_MIN).max(MACHINE_SCALE_MAX),
  builtBy: z.string().regex(AVATAR_MEMBER_ID),
  /** When the mechanic built it: its parts fly in from then on, the same for everyone. */
  builtAt: z.string(),
  updatedAt: z.string(),
});
export type Machine = z.infer<typeof MachineSchema>;

/**
 * `GET /api/lobby/machines?since=<rev>`: every machine (`full`), or what
 * changed since `since`, the revision they bring you to, and the server's
 * clock (so a build plays in step for everyone).
 */
export const MachineListSchema = z.object({
  rev: z.number().int().min(0),
  full: z.boolean(),
  machines: z.array(MachineSchema),
  gone: z.array(z.string().regex(MACHINE_ID)),
  now: z.string(),
});
export type MachineList = z.infer<typeof MachineListSchema>;

/** `GET /api/lobby/machines/me` (signed in): whether you're the mechanic. */
export const MachineMeSchema = z.object({
  memberId: z.string().regex(AVATAR_MEMBER_ID),
  mechanic: z.boolean(),
  /** An admin may take over the mechanic's powers to test them… */
  canStandIn: z.boolean(),
  /** …and has ("Be the mechanic"; it stops "Be the Lego bot"). */
  standIn: z.boolean(),
});
export type MachineMe = z.infer<typeof MachineMeSchema>;

/** `PUT /api/lobby/machines/me/stand-in` (admins). */
export const MachineStandInSchema = z.object({
  on: z.boolean(),
});
export type MachineStandIn = z.infer<typeof MachineStandInSchema>;

/** `POST /api/lobby/machines` (the mechanic): build a blueprint here. */
export const MachineBuildSchema = z.object({
  blueprint: z.string().regex(MACHINE_ID),
  x: machineCoord,
  z: machineCoord,
  turn: z.number().int().min(0).max(MACHINE_TURNS - 1),
  scale: z.number().min(MACHINE_SCALE_MIN).max(MACHINE_SCALE_MAX),
});
export type MachineBuild = z.infer<typeof MachineBuildSchema>;

/** A write's answer: the machine as it now is (absent once taken down) and the revision. */
export const MachineChangeSchema = z.object({
  rev: z.number().int().min(0),
  machine: MachineSchema.optional(),
});
export type MachineChange = z.infer<typeof MachineChangeSchema>;

// ---------------------------------------------------------------------------
// The rail registry and the brief, mirrored in apps/api (services/rails.py,
// services/brief.py) and held to tests/fixtures/{rails,brief}-golden.json.
// ---------------------------------------------------------------------------

export * from './rails.js';
export * from './brief.js';
