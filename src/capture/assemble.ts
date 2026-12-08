import type {
  CaptureFacts,
  DomDigest,
  Evidence,
  IntentProfile,
  NetworkSummary,
  RecipeReport,
  ScriptInventory,
  StorageHints,
  StyleSummary,
} from '../shared/evidence';

/**
 * Evidence assembly (pipeline step C9, data half). Pure: every capture
 * stage hands its section over and gets back the single typed Evidence
 * object that maps onto sections 1 and 2 of the Magic MD. Keeping this
 * separate from the DOM and network work makes the final shape unit
 * testable and impossible to assemble half-typed.
 */

export interface CaptureParts {
  jobId: string;
  /** The user's note, verbatim ('' when none). */
  note: string;
  intentProfile: IntentProfile;
  captureFacts: CaptureFacts;
  visualSpec: string;
  domDigest: DomDigest;
  styleSummary: StyleSummary;
  /** v0.9.0: optional design detail (section 2.4b). */
  designDetail?: Evidence['designDetail'];
  scriptInventory: ScriptInventory;
  networkSummary: NetworkSummary;
  storageHints: StorageHints;
  recipeReport: RecipeReport | null;
  warnings: string[];
}

export function assembleEvidence(parts: CaptureParts): Evidence {
  return {
    format: 'peel-evidence',
    formatVersion: 1,
    jobId: parts.jobId,
    note: parts.note,
    intentProfile: parts.intentProfile,
    captureFacts: parts.captureFacts,
    visualSpec: parts.visualSpec,
    domDigest: parts.domDigest,
    styleSummary: parts.styleSummary,
    ...(parts.designDetail != null ? { designDetail: parts.designDetail } : {}),
    scriptInventory: parts.scriptInventory,
    networkSummary: parts.networkSummary,
    storageHints: parts.storageHints,
    recipeReport: parts.recipeReport,
    warnings: parts.warnings,
  };
}
