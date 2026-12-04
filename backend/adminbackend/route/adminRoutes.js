const express = require('express');
const router = express.Router();
const { authenticate, requireAdmin } = require('../../middleware/auth');
const {
  getAllAdmins,
  getAdminById,
  updateAdmin,
  addAdmin,
  deleteAdmin,
  updateAcademicYearForAll,
  deleteDepartmentData,
} = require('../adminController/adminController');

// Admin management routes
// Any logged-in user may read the list (screens need academic_year); contact details
// are only returned to admin/principal (see getAllAdmins).
router.get('/all', authenticate, getAllAdmins); // Fetch all admins
// Managing admin accounts and the academic year: Nodel admin only (not the principal).
router.get('/:id', requireAdmin(), getAdminById); // Fetch admin by ID
router.put('/:id', requireAdmin(), updateAdmin); // Update admin details
router.post('/', requireAdmin(), addAdmin); // Add a new admin
router.delete('/:id', requireAdmin(), deleteAdmin); // Delete an admin
// Update academic year for all users
router.post('/update-academic-year', requireAdmin(), updateAcademicYearForAll);
// Delete all of one department's data for the current academic year (Nodel admin only).
// Needs { dept_id, confirm: "delete" } in the body.
router.post('/delete-department-data', requireAdmin(), deleteDepartmentData);

module.exports = router;