import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import {
  buildAuditEntries,
  serializeEntries,
  AuditContext,
  AgentAuditInput,
  AnyAuditEntry,
  auditEntriesToCsv,
  buildAgentAuditEntry,
  filterAuditEntries,
  parseAuditLog,
} from './auditCore';
import { isProFeatureEnabled, ProFeature, requirePro, TIER_DISPLAY } from '../../services/featureGates';
import { LicenseService } from '../../services/LicenseService';
import { debugWarn } from '../../common/logger';

/**
 * Appends DDL / destructive DML run against production-tagged connections to a
 * local JSONL audit file (NexQL Singularity feature). Recording is silent and
 * best-effort: it must never block or fail query execution. On lower tiers a
 * single per-session hint is shown the first time an auditable statement runs.
 */
export class AuditLogService {
  private static instance: AuditLogService;
  private context: vscode.ExtensionContext | undefined;
  private hintedThisSession = false;

  public static getInstance(): AuditLogService {
    if (!AuditLogService.instance) {
      AuditLogService.instance = new AuditLogService();
    }
    return AuditLogService.instance;
  }

  public initialize(context: vscode.ExtensionContext): void {
    this.context = context;
  }

  public logFilePath(): string | undefined {
    if (!this.context) { return undefined; }
    return path.join(this.context.globalStorageUri.fsPath, 'audit', 'prod-audit.jsonl');
  }

  /** Record auditable statements from an executed batch. Never throws. */
  public async record(ctx: AuditContext, statements: string[]): Promise<void> {
    try {
      const entries = buildAuditEntries(ctx, statements);
      if (entries.length === 0) { return; }

      if (!isProFeatureEnabled(ProFeature.AuditLog)) {
        this.hintOnce();
        return;
      }

      const file = this.logFilePath();
      if (!file) { return; }
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.appendFile(file, serializeEntries(entries), 'utf8');
    } catch (err) {
      debugWarn('AuditLogService: failed to append audit entries', err);
    }
  }

  /**
   * Record an agent write decision (approved, denied or cancelled) from the chat agent,
   * the bot, or an MCP tool. Team tier only; best-effort and never throws.
   */
  public async recordAgentDecision(input: AgentAuditInput): Promise<void> {
    try {
      if (!isProFeatureEnabled(ProFeature.AuditLog)) {
        return;
      }
      const file = this.logFilePath();
      if (!file) { return; }
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.appendFile(file, serializeEntries([buildAgentAuditEntry(input)]), 'utf8');
    } catch (err) {
      debugWarn('AuditLogService: failed to append agent audit entry', err);
    }
  }

  /** Read every parseable entry from the log (empty when none exists). */
  public async readEntries(): Promise<AnyAuditEntry[]> {
    const file = this.logFilePath();
    if (!file) { return []; }
    try {
      return parseAuditLog(await fs.promises.readFile(file, 'utf8'));
    } catch {
      return [];
    }
  }

  /** Export the audit trail to a JSONL or CSV file the user picks. Team tier. */
  public async exportLog(): Promise<void> {
    if (!(await requirePro(ProFeature.AuditLog))) { return; }
    const entries = await this.readEntries();
    if (entries.length === 0) {
      vscode.window.showInformationMessage('The audit log is empty — nothing to export yet.');
      return;
    }
    const scope = await vscode.window.showQuickPick(
      [
        { label: 'Everything', description: `${entries.length} entries`, source: undefined },
        { label: 'Agent approvals only', description: 'Chat agent, bot and MCP write decisions', source: 'agent' as const },
        { label: 'Notebook production DDL only', description: 'Prod DDL and destructive DML from notebooks', source: 'notebook' as const },
      ],
      { title: 'Export audit log', placeHolder: 'What should the export include?' },
    );
    if (!scope) { return; }
    const selected = filterAuditEntries(entries, { source: scope.source });
    const stamp = new Date().toISOString().slice(0, 10);
    const target = await vscode.window.showSaveDialog({
      title: 'Export audit log',
      defaultUri: vscode.Uri.file(path.join(this.defaultExportDir(), `nexql-audit-${stamp}.csv`)),
      filters: { CSV: ['csv'], JSONL: ['jsonl'] },
    });
    if (!target) { return; }
    try {
      const asCsv = !/\.jsonl?$/i.test(target.fsPath);
      const body = asCsv ? auditEntriesToCsv(selected) : serializeEntries(selected);
      await fs.promises.writeFile(target.fsPath, body, 'utf8');
      const choice = await vscode.window.showInformationMessage(
        `Exported ${selected.length} audit entries to ${path.basename(target.fsPath)}.`,
        'Reveal',
      );
      if (choice === 'Reveal') {
        void vscode.commands.executeCommand('revealFileInOS', target);
      }
    } catch (err) {
      debugWarn('AuditLogService: export failed', err);
      vscode.window.showErrorMessage('Could not write the audit export file.');
    }
  }

  private defaultExportDir(): string {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? require('os').homedir();
  }

  /** One nudge per session when prod DDL runs without the Team tier — never per-statement noise. */
  private hintOnce(): void {
    if (this.hintedThisSession || LicenseService.getInstance().getTier() === 'singularity') { return; }
    this.hintedThisSession = true;
    void vscode.window
      .showInformationMessage(
        `Production DDL detected. NexQL ${TIER_DISPLAY.singularity} keeps a local audit trail of schema changes on PROD connections.`,
        'Learn More',
      )
      .then((choice) => {
        if (choice === 'Learn More') {
          void vscode.commands.executeCommand('postgres-explorer.license.openUpgrade');
        }
      });
  }

  /** Open the audit log file (creates an empty one if none exists yet). */
  public async openLog(): Promise<void> {
    if (!(await requirePro(ProFeature.AuditLog))) { return; }
    const file = this.logFilePath();
    if (!file) {
      vscode.window.showWarningMessage('Audit log unavailable — extension storage not initialized.');
      return;
    }
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      if (!fs.existsSync(file)) {
        await fs.promises.writeFile(file, '', 'utf8');
      }
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch (err) {
      debugWarn('AuditLogService: failed to open audit log', err);
      vscode.window.showErrorMessage('Could not open the audit log file.');
    }
  }
}
