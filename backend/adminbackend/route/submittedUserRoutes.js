const express = require('express');
const router = express.Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const {
  getAllSubmittedData,
  toggleLockSubmittedData,
  deleteSubmittedData,
  getDistinctSubmittedAcademicYears // <-- Add this
} = require('../adminController/submittedUserController');

// GET all submitted data
router.get('/', requireRole('staff'), getAllSubmittedData);

// GET distinct academic years from submitted_data
router.get('/distinct/years', requireRole('staff', 'office'), getDistinctSubmittedAcademicYears);

// PATCH lock/unlock
router.patch('/:id/lock', requireRole('staff'), toggleLockSubmittedData);

// DELETE a submitted entry
router.delete('/:id', requireRole('staff'), deleteSubmittedData);

module.exports = router;