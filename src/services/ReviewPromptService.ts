import * as vscode from 'vscode';

/** Global-state key holding {@link ReviewPromptState}. */
export const REVIEW_PROMPT_STATE_KEY = 'postgres-explorer.reviewPrompt';

/** Where to leave a review: the VS Code Marketplace, or Open VSX for Cursor, VSCodium, Windsurf and others. */
export const MARKETPLACE_REVIEW_URL =
  'https://marketplace.visualstudio.com/items?itemName=ric-v.postgres-explorer&ssr=false#review-details';
export const OPEN_VSX_REVIEW_URL = 'https://open-vsx.org/extension/ric-v/postgres-explorer/reviews';

/** Ask only after this long since NexQL was first seen on this machine. */
export const MIN_DAYS_SINCE_FIRST_SEEN = 7;
/** ...and only after NexQL was used on this many different days. */
export const MIN_ACTIVE_DAYS = 3;
/** ...and only after this many queries succeeded. */
export const MIN_SUCCESSFUL_QUERIES = 10;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Only the count matters, so the stored list of active days stops growing here. */
const MAX_STORED_DAYS = MIN_ACTIVE_DAYS;

export interface ReviewPromptState {
  /** Epoch milliseconds when this state was first written. */
  firstSeen: number;
  /** Distinct local days (YYYY-MM-DD) with at least one successful query, capped. */
  activeDays: string[];
  successfulQueries: number;
  /** True once the question was shown, whatever the answer. It is never shown twice. */
  asked: boolean;
}

export function emptyReviewPromptState(now: number): ReviewPromptState {
  return { firstSeen: now, activeDays: [], successfulQueries: 0, asked: false };
}

function localDay(now: number): string {
  const d = new Date(now);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Counts one successful query. Pure: returns a new state. */
export function recordSuccessfulQuery(state: ReviewPromptState, now: number): ReviewPromptState {
  const day = localDay(now);
  const activeDays =
    state.activeDays.includes(day) || state.activeDays.length >= MAX_STORED_DAYS
      ? state.activeDays
      : [...state.activeDays, day];
  return { ...state, activeDays, successfulQueries: state.successfulQueries + 1 };
}

/** True when the one-time review question may be shown now. */
export function shouldAskForReview(state: ReviewPromptState, now: number): boolean {
  return (
    !state.asked &&
    now - state.firstSeen >= MIN_DAYS_SINCE_FIRST_SEEN * DAY_MS &&
    state.activeDays.length >= MIN_ACTIVE_DAYS &&
    state.successfulQueries >= MIN_SUCCESSFUL_QUERIES
  );
}

/** The review page for the editor NexQL runs in. */
export function reviewUrlFor(appName: string | undefined): string {
  return appName && appName.includes('Visual Studio Code') ? MARKETPLACE_REVIEW_URL : OPEN_VSX_REVIEW_URL;
}

/**
 * Asks once for a Marketplace or Open VSX review, after a week of real use.
 * Counting happens in global state on this machine only; nothing is sent anywhere.
 */
export class ReviewPromptService {
  private static instance: ReviewPromptService | undefined;
  private context: vscode.ExtensionContext | undefined;
  private showing = false;

  public static getInstance(): ReviewPromptService {
    if (!ReviewPromptService.instance) {
      ReviewPromptService.instance = new ReviewPromptService();
    }
    return ReviewPromptService.instance;
  }

  /** Test hook. */
  public static resetForTests(): void {
    ReviewPromptService.instance = undefined;
  }

  public initialize(context: vscode.ExtensionContext): void {
    this.context = context;
  }

  /** Call after a query succeeded. Never throws and never blocks the caller. */
  public noteSuccessfulQuery(now: number = Date.now()): void {
    void this.handleSuccessfulQuery(now).catch(() => undefined);
  }

  private async handleSuccessfulQuery(now: number): Promise<void> {
    const context = this.context;
    if (!context || context.extensionMode === vscode.ExtensionMode.Test) {
      return;
    }
    const stored = context.globalState.get<ReviewPromptState>(REVIEW_PROMPT_STATE_KEY);
    const current = stored ?? emptyReviewPromptState(now);
    if (current.asked) {
      return;
    }
    const next = recordSuccessfulQuery(current, now);
    if (!shouldAskForReview(next, now) || this.showing) {
      await context.globalState.update(REVIEW_PROMPT_STATE_KEY, next);
      return;
    }
    this.showing = true;
    await context.globalState.update(REVIEW_PROMPT_STATE_KEY, { ...next, asked: true });
    try {
      const choice = await vscode.window.showInformationMessage(
        'Is NexQL useful to you? A short review helps other Postgres developers find it.',
        'Write a review',
        'No thanks'
      );
      if (choice === 'Write a review') {
        await vscode.env.openExternal(vscode.Uri.parse(reviewUrlFor(vscode.env.appName)));
      }
    } finally {
      this.showing = false;
    }
  }
}
