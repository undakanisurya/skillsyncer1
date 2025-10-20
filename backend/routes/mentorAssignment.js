const express = require('express');
const { protect } = require('../middleware/auth');
const { 
  assignMentorToJobSeeker, 
  processAssignmentQueue, 
  getAssignmentStatistics,
  validateAssignments,
  ensureMinimumMentors,
  getMentorAssignment,
  processSelectedJobseekers
} = require('../utils/mentorAssignment');
const User = require('../models/User');

const router = express.Router();

// @desc    Assign mentor to jobseeker
// @route   POST /api/mentor-assignment/assign
// @access  Private (Admin only)
router.post('/assign', protect, async (req, res) => {
  try {
    const { jobseekerId, grade, category } = req.body;

    if (!jobseekerId || !grade) {
      return res.status(400).json({
        success: false,
        message: 'Jobseeker ID and grade are required'
      });
    }

    const result = await assignMentorToJobSeeker(jobseekerId, grade, category);
    
    if (result.success) {
      res.status(200).json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (error) {
    console.error('Error in mentor assignment route:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error.message
    });
  }
});

// @desc    Process assignment queue
// @route   POST /api/mentor-assignment/process-queue
// @access  Private (Admin only)
router.post('/process-queue', protect, async (req, res) => {
  try {
    const result = await processAssignmentQueue();
    res.status(200).json(result);
  } catch (error) {
    console.error('Error processing assignment queue:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to process queue',
      error: error.message
    });
  }
});

// @desc    Get assignment statistics
// @route   GET /api/mentor-assignment/statistics
// @access  Private (Admin only)
router.get('/statistics', protect, async (req, res) => {
  try {
    const result = await getAssignmentStatistics();
    res.status(200).json(result);
  } catch (error) {
    console.error('Error getting assignment statistics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get statistics',
      error: error.message
    });
  }
});

// @desc    Validate assignments
// @route   GET /api/mentor-assignment/validate
// @access  Private (Admin only)
router.get('/validate', protect, async (req, res) => {
  try {
    const result = await validateAssignments();
    res.status(200).json(result);
  } catch (error) {
    console.error('Error validating assignments:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to validate assignments',
      error: error.message
    });
  }
});

// @desc    Ensure minimum mentors for category
// @route   POST /api/mentor-assignment/check-availability
// @access  Private (Admin only)
router.post('/check-availability', protect, async (req, res) => {
  try {
    const { category } = req.body;

    if (!category) {
      return res.status(400).json({
        success: false,
        message: 'Category is required'
      });
    }

    // Only check availability, never create mentors
    const result = await ensureMinimumMentors(category);
    res.status(200).json(result);
  } catch (error) {
    console.error('Error checking mentor availability:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check mentor availability',
      error: error.message
    });
  }
});

// @desc    Get current user's mentor assignment
// @route   GET /api/mentor-assignment/my-mentor
// @access  Private (Jobseeker only)
router.get('/my-mentor', protect, async (req, res) => {
  try {
    const jobseekerId = req.user.id;
    const { applicationId } = req.query;
    let result = await getMentorAssignment(jobseekerId, applicationId);
    
    // If no mentor yet but grade exists, attempt auto-assignment on-demand
    if (result && result.success && !result.jobseeker.hasMentor) {
      try {
        const user = await User.findById(jobseekerId).select('profile');
        const grade = user?.profile?.grade || null;
        const category = user?.profile?.preferredCategory || null;
        if (grade) {
          const attempt = await assignMentorToJobSeeker(jobseekerId, grade, category);
          if (attempt && attempt.success && attempt.mentorAssigned) {
            // Recompute payload after assignment
            result = await getMentorAssignment(jobseekerId, applicationId);
          }
        }
      } catch (_) {}
    }
    
    if (result.success) {
      res.status(200).json(result);
    } else {
      res.status(404).json(result);
    }
  } catch (error) {
    console.error('Error in get my mentor route:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error.message
    });
  }
});

// @desc    Get current user's mentees
// @route   GET /api/mentor-assignment/my-mentees
// @access  Private (Mentor only)
router.get('/my-mentees', protect, async (req, res) => {
  try {
    const mentorId = req.user.id;
    const result = await getMentorMentees(mentorId);
    
    if (result.success) {
      res.status(200).json(result);
    } else {
      res.status(404).json(result);
    }
  } catch (error) {
    console.error('Error in get my mentees route:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error.message
    });
  }
});

// @desc    Process all selected jobseekers and assign mentors
// @route   POST /api/mentor-assignment/process-selected
// @access  Private (Admin only)
router.post('/process-selected', protect, async (req, res) => {
  try {
    const result = await processSelectedJobseekers();
    res.status(200).json(result);
  } catch (error) {
    console.error('Error in process selected jobseekers route:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: error.message
    });
  }
});

module.exports = router;
