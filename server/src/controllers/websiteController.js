import { asyncHandler } from '../utils/asyncHandler.js';
import {
  createWebsiteForUser,
  listWebsitesForUser,
  getWebsiteForUser,
  updateWebsiteForUser,
  deleteWebsiteForUser,
} from '../services/websiteService.js';

export const createWebsite = asyncHandler(async (req, res) => {
  // req.user._id comes from verified JWT/cookie auth; body fields are validated/stripped.
  const website = await createWebsiteForUser(req.user._id, req.body);

  res.status(201).json({
    success: true,
    message: 'Website added successfully',
    data: { website },
  });
});

export const listWebsites = asyncHandler(async (req, res) => {
  const websites = await listWebsitesForUser(req.user._id);

  res.status(200).json({
    success: true,
    message: 'Websites retrieved successfully',
    data: { websites, count: websites.length },
  });
});

export const getWebsite = asyncHandler(async (req, res) => {
  const website = await getWebsiteForUser(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    message: 'Website retrieved successfully',
    data: { website },
  });
});

export const updateWebsite = asyncHandler(async (req, res) => {
  const website = await updateWebsiteForUser(req.user._id, req.params.id, req.body);

  res.status(200).json({
    success: true,
    message: 'Website updated successfully',
    data: { website },
  });
});

export const deleteWebsite = asyncHandler(async (req, res) => {
  await deleteWebsiteForUser(req.user._id, req.params.id);

  res.status(200).json({
    success: true,
    message: 'Website deleted successfully',
    data: null,
  });
});
