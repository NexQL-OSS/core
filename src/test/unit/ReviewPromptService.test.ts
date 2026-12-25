import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import {
  MARKETPLACE_REVIEW_URL,
  MIN_ACTIVE_DAYS,
  MIN_SUCCESSFUL_QUERIES,
  OPEN_VSX_REVIEW_URL,
  REVIEW_PROMPT_STATE_KEY,
  ReviewPromptService,
  ReviewPromptState,
  emptyReviewPromptState,
  recordSuccessfulQuery,
  reviewUrlFor,
  shouldAskForReview,
} from '../../services/ReviewPromptService';

const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2026, 0, 5, 10, 0, 0).getTime();

/** Queries spread over `days` days, `perDay` each, starting at START. */
function usedFor(days: number, perDay: number): ReviewPromptState {
  let state = emptyReviewPromptState(START);
  for (let d = 0; d < days; d++) {
    for (let q = 0; q < perDay; q++) {
      state = recordSuccessfulQuery(state, START + d * DAY + q * 1000);
    }
  }
  return state;
}

describe('ReviewPromptService', () => {
  describe('rules', () => {
    it('counts queries and distinct days, capped at what the rule needs', () => {
      const state = usedFor(5, 4);
      expect(state.successfulQueries).to.equal(20);
      expect(state.activeDays).to.have.length(MIN_ACTIVE_DAYS);
    });

    it('waits a week even with heavy use', () => {
      const state = usedFor(3, 10);
      expect(shouldAskForReview(state, START + 6 * DAY)).to.be.false;
      expect(shouldAskForReview(state, START + 7 * DAY)).to.be.true;
    });

    it('needs enough active days', () => {
      const state = usedFor(MIN_ACTIVE_DAYS - 1, 20);
      expect(shouldAskForReview(state, START + 30 * DAY)).to.be.false;
    });

    it('needs enough successful queries', () => {
      const state = usedFor(MIN_ACTIVE_DAYS, 1);
      expect(state.successfulQueries).to.be.lessThan(MIN_SUCCESSFUL_QUERIES);
      expect(shouldAskForReview(state, START + 30 * DAY)).to.be.false;
    });

    it('never asks twice', () => {
      const state = { ...usedFor(5, 5), asked: true };
      expect(shouldAskForReview(state, START + 30 * DAY)).to.be.false;
    });

    it('sends VS Code users to the Marketplace and others to Open VSX', () => {
      expect(reviewUrlFor('Visual Studio Code')).to.equal(MARKETPLACE_REVIEW_URL);
      expect(reviewUrlFor('Visual Studio Code - Insiders')).to.equal(MARKETPLACE_REVIEW_URL);
      expect(reviewUrlFor('Cursor')).to.equal(OPEN_VSX_REVIEW_URL);
      expect(reviewUrlFor('VSCodium')).to.equal(OPEN_VSX_REVIEW_URL);
      expect(reviewUrlFor(undefined)).to.equal(OPEN_VSX_REVIEW_URL);
    });
  });

  describe('service', () => {
    let sandbox: sinon.SinonSandbox;
    let store: Map<string, unknown>;
    let showStub: sinon.SinonStub;
    let openStub: sinon.SinonStub;

    function contextFor(mode: vscode.ExtensionMode): vscode.ExtensionContext {
      return {
        extensionMode: mode,
        globalState: {
          get: (key: string) => store.get(key),
          update: async (key: string, value: unknown) => {
            store.set(key, value);
          },
        },
      } as unknown as vscode.ExtensionContext;
    }

    async function settle(): Promise<void> {
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }

    beforeEach(() => {
      sandbox = sinon.createSandbox();
      store = new Map();
      ReviewPromptService.resetForTests();
      showStub = sandbox.stub(vscode.window, 'showInformationMessage').resolves('Write a review' as any);
      openStub = sandbox.stub(vscode.env, 'openExternal').resolves(true);
    });

    afterEach(() => {
      sandbox.restore();
      ReviewPromptService.resetForTests();
    });

    it('asks once when the rule is met, records it, and opens the review page on yes', async () => {
      const service = ReviewPromptService.getInstance();
      service.initialize(contextFor(vscode.ExtensionMode.Production));
      store.set(REVIEW_PROMPT_STATE_KEY, usedFor(MIN_ACTIVE_DAYS, 5));

      service.noteSuccessfulQuery(START + 8 * DAY);
      await settle();

      expect(showStub.calledOnce).to.be.true;
      expect(openStub.calledOnce).to.be.true;
      expect((store.get(REVIEW_PROMPT_STATE_KEY) as ReviewPromptState).asked).to.be.true;

      service.noteSuccessfulQuery(START + 9 * DAY);
      await settle();
      expect(showStub.calledOnce).to.be.true;
    });

    it('does not open anything when the answer is no', async () => {
      showStub.resolves('No thanks' as any);
      const service = ReviewPromptService.getInstance();
      service.initialize(contextFor(vscode.ExtensionMode.Production));
      store.set(REVIEW_PROMPT_STATE_KEY, usedFor(MIN_ACTIVE_DAYS, 5));

      service.noteSuccessfulQuery(START + 8 * DAY);
      await settle();

      expect(showStub.calledOnce).to.be.true;
      expect(openStub.called).to.be.false;
    });

    it('only counts before the rule is met', async () => {
      const service = ReviewPromptService.getInstance();
      service.initialize(contextFor(vscode.ExtensionMode.Production));

      service.noteSuccessfulQuery(START);
      await settle();

      expect(showStub.called).to.be.false;
      expect((store.get(REVIEW_PROMPT_STATE_KEY) as ReviewPromptState).successfulQueries).to.equal(1);
    });

    it('stays silent in extension test hosts', async () => {
      const service = ReviewPromptService.getInstance();
      service.initialize(contextFor(vscode.ExtensionMode.Test));
      store.set(REVIEW_PROMPT_STATE_KEY, usedFor(MIN_ACTIVE_DAYS, 5));

      service.noteSuccessfulQuery(START + 8 * DAY);
      await settle();

      expect(showStub.called).to.be.false;
      expect(store.get(REVIEW_PROMPT_STATE_KEY)).to.deep.equal(usedFor(MIN_ACTIVE_DAYS, 5));
    });
  });
});
