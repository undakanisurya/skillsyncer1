const express = require('express');
const User = require('../models/User');
const InternshipApplication = require('../models/InternshipApplication');
const { assignMentorToJobSeeker } = require('../utils/mentorAssignment');

const router = express.Router();

// @desc    Fix mentor assignments for job seekers who should have mentors but don't
// @route   POST /api/mentor-fix/assign-missing-mentors
// @access  Private (Admin only)
router.post('/assign-missing-mentors', async (req, res) => {
  try {
    console.log('🔧 Starting to fix missing mentor assignments...');

    // Find job seekers who should have mentors but don't
    const jobseekersNeedingMentors = await User.find({
      role: 'jobseeker',
      'profile.grade': { $in: ['A', 'B'] },
      'profile.assignedMentor': { $exists: false }
    });

    console.log(`Found ${jobseekersNeedingMentors.length} job seekers with grades but no mentors`);

    let assignedCount = 0;
    let failedCount = 0;
    const assignmentDetails = [];

    for (const jobseeker of jobseekersNeedingMentors) {
      try {
        // Check if they have been selected for an internship
        const selectedApplication = await InternshipApplication.findOne({ 
          jobseekerId: jobseeker._id, 
          status: 'selected' 
        });

        if (!selectedApplication) {
          console.log(`⏭️  Skipping ${jobseeker.name} - not selected for internship`);
          assignmentDetails.push({
            jobseeker: jobseeker.name,
            status: 'skipped',
            reason: 'Not selected for internship'
          });
          continue;
        }

        console.log(`🔄 Attempting to assign mentor to ${jobseeker.name} (Grade: ${jobseeker.profile.grade})`);

        // Try to assign mentor
        const result = await assignMentorToJobSeeker(
          jobseeker._id, 
          jobseeker.profile.grade, 
          selectedApplication.internshipDetails?.title || null
        );

        if (result.success && result.mentorAssigned) {
          console.log(`✅ Successfully assigned mentor to ${jobseeker.name}`);
          assignedCount++;
          assignmentDetails.push({
            jobseeker: jobseeker.name,
            status: 'assigned',
            mentor: result.mentor?.name || 'Unknown',
            grade: jobseeker.profile.grade
          });
        } else {
          console.log(`❌ Failed to assign mentor to ${jobseeker.name}: ${result.message}`);
          failedCount++;
          assignmentDetails.push({
            jobseeker: jobseeker.name,
            status: 'failed',
            reason: result.message || 'Unknown error'
          });
        }

      } catch (error) {
        console.error(`❌ Error processing ${jobseeker.name}:`, error.message);
        failedCount++;
        assignmentDetails.push({
          jobseeker: jobseeker.name,
          status: 'error',
          reason: error.message
        });
      }
    }

    console.log('✅ Mentor assignment fix completed!');

    res.json({
      success: true,
      message: 'Mentor assignment fix completed',
      assigned: assignedCount,
      failed: failedCount,
      total: jobseekersNeedingMentors.length,
      details: assignmentDetails
    });

  } catch (error) {
    console.error('❌ Mentor assignment fix failed:', error);
    res.status(500).json({
      success: false,
      message: 'Mentor assignment fix failed',
      error: error.message
    });
  }
});

// @desc    Get status of job seekers who need mentors
// @route   GET /api/mentor-fix/status
// @access  Private (Admin only)
router.get('/status', async (req, res) => {
  try {
    // Find job seekers with grades but no mentors
    const jobseekersWithGrades = await User.find({
      role: 'jobseeker',
      'profile.grade': { $in: ['A', 'B'] }
    });

    const jobseekersWithMentors = jobseekersWithGrades.filter(js => js.profile?.assignedMentor);
    const jobseekersWithoutMentors = jobseekersWithGrades.filter(js => !js.profile?.assignedMentor);

    // Check which ones without mentors have been selected for internships
    const jobseekersNeedingMentors = [];
    for (const jobseeker of jobseekersWithoutMentors) {
      const selectedApplication = await InternshipApplication.findOne({ 
        jobseekerId: jobseeker._id, 
        status: 'selected' 
      });
      
      if (selectedApplication) {
        jobseekersNeedingMentors.push({
          name: jobseeker.name,
          email: jobseeker.email,
          grade: jobseeker.profile.grade,
          internship: selectedApplication.internshipDetails?.title || 'Unknown'
        });
      }
    }

    res.json({
      success: true,
      data: {
        totalWithGrades: jobseekersWithGrades.length,
        withMentors: jobseekersWithMentors.length,
        withoutMentors: jobseekersWithoutMentors.length,
        needingMentors: jobseekersNeedingMentors.length,
        jobseekersNeedingMentors
      }
    });

  } catch (error) {
    console.error('❌ Status check failed:', error);
    res.status(500).json({
      success: false,
      message: 'Status check failed',
      error: error.message
    });
  }
});

module.exports = router;
