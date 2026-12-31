import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import {
  generateWebsiteSuggestions,
  listWebsiteSuggestions,
} from '../services/aiSuggestionService.js';
import { listSuggestionsQuerySchema } from '../validators/aiSuggestionValidator.js';
import { extractRequestContext, recordAuditLog } from '../services/auditLogService.js';

export const generateSuggestions = asyncHandler(async (req, res) => {
  const result = await generateWebsiteSuggestions(
    req.user._id,
    req.params.id,
    req.body
  );

  await recordAuditLog({
    actor: req.user._id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'ai.suggestion_generated',
    resourceType: 'ai_suggestion',
    resourceId: result.suggestion.id,
    metadata: {
      websiteId: result.website.id,
      websiteName: result.website.name,
      focus: result.suggestion.focus,
      model: result.suggestion.model,
      suggestionCount: result.suggestion.suggestions.length,
    },
    ...extractRequestContext(req),
  });

  res.status(201).json({
    success: true,
    message: 'AI suggestions generated successfully',
    data: {
      suggestion: result.suggestion,
      usage: result.usage,
    },
  });
});

export const listSuggestions = asyncHandler(async (req, res) => {
  const parsed = listSuggestionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'query',
      message: issue.message,
    }));
    throw new ApiError(400, 'Validation failed', 'VALIDATION_ERROR', details);
  }

  const result = await listWebsiteSuggestions(req.user._id, req.params.id, parsed.data);

  res.status(200).json({
    success: true,
    message: 'AI suggestions retrieved successfully',
    data: result,
  });
});
