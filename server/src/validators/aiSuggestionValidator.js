import { z } from 'zod';
import {
  AI_SUGGESTION_CATEGORIES,
  AI_SUGGESTION_FOCUSES,
  AI_SUGGESTION_PRIORITIES,
  AI_SUGGESTION_BASES,
} from '../models/AiSuggestion.js';

// Strict schema with no free-text user prompt field to prevent direct prompt injection.
export const generateSuggestionsSchema = z.strictObject({
  focus: z.enum([...AI_SUGGESTION_FOCUSES]).optional().default('all'),
});

export const listSuggestionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(50).optional().default(10),
});

export const openAiStructuredResponseSchema = z.object({
  summary: z.string().trim().min(1).max(800),
  suggestions: z
    .array(
      z.object({
        category: z.enum([...AI_SUGGESTION_CATEGORIES]),
        title: z.string().trim().min(1).max(140),
        recommendation: z.string().trim().min(1).max(1000),
        priority: z.enum([...AI_SUGGESTION_PRIORITIES]),
        basis: z.enum([...AI_SUGGESTION_BASES]),
        verificationNote: z.string().trim().max(500).optional().default(''),
      })
    )
    .min(1)
    .max(15),
});
