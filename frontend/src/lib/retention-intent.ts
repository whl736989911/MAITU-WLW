import { parseJsonDocument } from './json-document'
import { createMutationIntent } from './mutation-intent'
import { parseRetentionPolicy, parseRetentionRun } from './retention'

/** Two canonical stores: policy configuration and the preview/execute run chain. Keys and bodies are frozen. */
export const useRetentionPolicyIntent = createMutationIntent(raw => parseRetentionPolicy(parseJsonDocument(raw)))
export const useRetentionRunIntent = createMutationIntent(raw => parseRetentionRun(parseJsonDocument(raw)))
