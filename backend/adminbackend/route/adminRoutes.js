const express = require('express');
const router = express.Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const {
  getAllAdmins,
  getAdminById,
  updateAdmin,
  addAdmin,
  deleteAdmin,
  updateAcademicYearForAll,
} = require('../adminController/adminController');

// Admin management routes
router.get('/all', authenticate, getAllAdmins); // Fetch all admins
router.get('/:id', requireRole('staff'), getAdminById); // Fetch admin by ID
router.put('/:id', requireRole('staff'), updateAdmin); // Update admin details
router.post('/', requireRole('staff'), addAdmin); // Add a new admin
router.delete('/:id', requireRole('staff'), deleteAdmin); // Delete an admin
// Update academic year for all users
router.post('/update-academic-year', requireRole('staff'), updateAcademicYearForAll);

module.exports = router;