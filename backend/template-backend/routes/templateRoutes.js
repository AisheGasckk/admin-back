const express = require('express');
const router = express.Router();
const { requireRole } = require('../../middleware/auth');
const templateController = require('../controllers/templateController'); // <-- FIXED PATH
const officeUserController = require('../../adminbackend/adminController/officeusercontroller');

router.get('/department-enrollment-summary', requireRole('staff'), templateController.getDepartmentEnrollmentSummary);
router.get('/department-examination-summary', requireRole('staff'), templateController.getDepartmentExaminationSummary);
router.get('/teaching-staff-summary', requireRole('staff'), templateController.getTeachingStaffSummary);
router.get('/non-teaching-staff-summary', requireRole('staff'), templateController.getNonTeachingStaffSummary);
router.get('/distinct-academic-years', requireRole('staff'), officeUserController.getDistinctAcademicYears);

module.exports = router;