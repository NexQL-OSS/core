/**
 * Labels each statement of a migration safe, locking or destructive. Heavy
 * locks and table rewrites come from the DDL lock-risk analyzer. Pure.
 */
import { analyzeDdlLockRisk, tokenizeSql } from '../../services/ddlLockRisk';

export type RiskLabel = 'safe' | 'locking' | 'destructive';

export interface LabelContext {
  /** The statement removes an object that the other schema does not have. */
  removes?: boolean;
  /** The statement only touches a table that this migration creates. */
  newTable?: boolean;
}

export function labelStatement(sql: string, context: LabelContext = {}): { label: RiskLabel; reason?: string } {
  const findings = analyzeDdlLockRisk(sql);
  const danger = findings.find((f) => f.severity === 'danger');
  if (context.removes || danger) {
    return { label: 'destructive', reason: danger?.message ?? 'Removes something that exists now.' };
  }
  if (context.newTable) {
    return { label: 'safe' };
  }
  const warning = findings.find((f) => f.severity === 'warning');
  if (warning) {
    return { label: 'locking', reason: warning.message };
  }
  const words = tokenizeSql(sql).filter((t) => t.type === 'word').slice(0, 4).map((t) => t.upper);
  const [first, second] = words;
  if (first === 'ALTER' && second === 'TABLE') {
    return { label: 'locking', reason: 'ALTER TABLE blocks other sessions of the table while it runs.' };
  }
  if (first === 'DROP') {
    return { label: 'locking', reason: 'Takes an exclusive lock on the object and what it belongs to.' };
  }
  if (first === 'CREATE' && ['TRIGGER', 'CONSTRAINT', 'POLICY'].includes(second)) {
    return { label: 'locking', reason: 'Locks the table against writes while it is created.' };
  }
  if (first === 'CREATE' && words.join(' ').startsWith('CREATE OR REPLACE VIEW')) {
    return { label: 'locking', reason: 'Replacing a view locks it against reads until commit.' };
  }
  return { label: 'safe' };
}
