const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/User');
const InternshipApplication = require('../models/InternshipApplication');
const { assignMentorToJobSeeker } = require('../utils/mentorAssignment');

const router = express.Router();

// @desc    Reassign job seekers from auto-created mentors to real mentors
// @route   POST /api/mentor-reassign/fix-assignments
// @access  Private (Admin only)
router.post('/fix-assignments', async (req, res) => {
  try {
    console.log('🔄 Starting mentor reassignment process...');

    // Find job seekers with grades A and B who are assigned to auto-created mentors
    // AND have been selected for an internship
    const jobseekersToReassign = await User.find({
      role: 'jobseeker',
      'profile.grade': { $in: ['A', 'B'] },
      'profile.assignedMentor': { $exists: true, $ne: null }
    }).populate('profile.assignedMentor', 'name email');

    // Filter to only include those who have been selected for internships
    const jobseekersWithSelections = [];
    for (const jobseeker of jobseekersToReassign) {
      const selectedApp = await InternshipApplication.findOne({ 
        jobseekerId: jobseeker._id, 
        status: 'selected' 
      });
      if (selectedApp) {
        jobseekersWithSelections.push(jobseeker);
      }
    }

    console.log(`Found ${jobseekersToReassign.length} job seekers with grades A or B`);
    console.log(`Found ${jobseekersWithSelections.length} job seekers who have been selected for internships`);

    // Filter out those assigned to auto-created mentors (only from selected job seekers)
    const jobseekersWithAutoMentors = jobseekersWithSelections.filter(js => {
      const mentor = js.profile.assignedMentor;
      return mentor && (
        mentor.email.includes('@skillsyncer.com') && 
        mentor.name.startsWith('Mentor ')
      );
    });

    console.log(`Selected job seekers assigned to auto-created mentors: ${jobseekersWithAutoMentors.length}`);

    if (jobseekersWithAutoMentors.length === 0) {
      return res.json({
        success: true,
        message: 'No job seekers assigned to auto-created mentors found!',
        reassigned: 0,
        deleted: 0
      });
    }

    // Find real mentors with grades A and B
    const realMentors = await User.find({
      $or: [{ role: 'mentor' }, { secondaryRoles: 'mentor' }],
      isActive: true,
      'mentorProfile.grade': { $in: ['A', 'B'] },
      email: { $not: /@skillsyncer\.com$/ }
    }).select('_id name email mentorProfile.grade mentorProfile.currentMentees mentorProfile.maxMentees');

    console.log(`Found ${realMentors.length} real mentors`);

    if (realMentors.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No real mentors found! Please create mentors with grades A and B first.'
      });
    }

    const gradeAMentors = realMentors.filter(m => m.mentorProfile?.grade === 'A');
    const gradeBMentors = realMentors.filter(m => m.mentorProfile?.grade === 'B');

    console.log(`Grade A mentors: ${gradeAMentors.length}`);
    console.log(`Grade B mentors: ${gradeBMentors.length}`);

    // Reassign job seekers to real mentors
    let reassignedCount = 0;
    let failedCount = 0;
    const reassignmentDetails = [];

    for (const jobseeker of jobseekersWithAutoMentors) {
      try {
        const grade = jobseeker.profile.grade;
        const availableMentors = grade === 'A' ? gradeAMentors : gradeBMentors;
        
        if (availableMentors.length === 0) {
          console.log(`No Grade ${grade} mentors available for ${jobseeker.name}`);
          failedCount++;
          reassignmentDetails.push({
            jobseeker: jobseeker.name,
            status: 'failed',
            reason: `No Grade ${grade} mentors available`
          });
          continue;
        }

        // Find mentor with least mentees (load balancing)
        const bestMentor = availableMentors.reduce((best, current) => {
          const bestLoad = (best.mentorProfile?.currentMentees || 0) / (best.mentorProfile?.maxMentees || 5);
          const currentLoad = (current.mentorProfile?.currentMentees || 0) / (current.mentorProfile?.maxMentees || 5);
          return currentLoad < bestLoad ? current : best;
        });

        // Remove old assignment
        jobseeker.profile.assignedMentor = null;
        jobseeker.profile.mentorAssignmentDate = null;
        await jobseeker.save();

        // Assign new mentor
        jobseeker.profile.assignedMentor = bestMentor._id;
        jobseeker.profile.mentorAssignmentDate = new Date();
        await jobseeker.save();

        // Update mentor's mentee count
        if (!bestMentor.mentorProfile) bestMentor.mentorProfile = {};
        bestMentor.mentorProfile.currentMentees = (bestMentor.mentorProfile.currentMentees || 0) + 1;
        await bestMentor.save();

        console.log(`✅ ${jobseeker.name} (Grade ${grade}) → ${bestMentor.name}`);
        reassignedCount++;
        reassignmentDetails.push({
          jobseeker: jobseeker.name,
          oldMentor: jobseekersWithAutoMentors.find(js => js._id.toString() === jobseeker._id.toString())?.profile.assignedMentor?.name,
          newMentor: bestMentor.name,
          status: 'success'
        });

      } catch (error) {
        console.log(`❌ Failed to reassign ${jobseeker.name}: ${error.message}`);
        failedCount++;
        reassignmentDetails.push({
          jobseeker: jobseeker.name,
          status: 'failed',
          reason: error.message
        });
      }
    }

    // Clean up auto-created mentors
    console.log('🗑️ Cleaning up auto-created mentors...');
    
    const autoCreatedMentors = await User.find({
      $or: [{ role: 'mentor' }, { secondaryRoles: 'mentor' }],
      email: { $regex: /@skillsyncer\.com$/ },
      name: { $regex: /^Mentor [A-Z] - / }
    });

    let deletedCount = 0;
    for (const mentor of autoCreatedMentors) {
      try {
        // Check if any job seekers are still assigned
        const assignedCount = await User.countDocuments({
          'profile.assignedMentor': mentor._id
        });

        if (assignedCount > 0) {
          console.log(`⚠️ Skipping ${mentor.name} - still has ${assignedCount} assigned job seekers`);
          continue;
        }

        await User.findByIdAndDelete(mentor._id);
        console.log(`🗑️ Deleted: ${mentor.name} (${mentor.email})`);
        deletedCount++;
      } catch (error) {
        console.log(`❌ Error deleting ${mentor.name}: ${error.message}`);
      }
    }

    console.log('✅ Reassignment completed!');

    res.json({
      success: true,
      message: 'Mentor reassignment completed successfully',
      reassigned: reassignedCount,
      failed: failedCount,
      deleted: deletedCount,
      details: reassignmentDetails
    });

  } catch (error) {
    console.error('❌ Reassignment failed:', error);
    res.status(500).json({
      success: false,
      message: 'Reassignment failed',
      error: error.message
    });
  }
});

// @desc    Get current mentor assignment status
// @route   GET /api/mentor-reassign/status
// @access  Private (Admin only)
router.get('/status', async (req, res) => {
  try {
    // Find job seekers assigned to auto-created mentors
    const jobseekersWithGrades = await User.find({
      role: 'jobseeker',
      'profile.grade': { $in: ['A', 'B'] },
      'profile.assignedMentor': { $exists: true, $ne: null }
    }).populate('profile.assignedMentor', 'name email');

    // Filter to only include those who have been selected for internships
    const jobseekersWithSelections = [];
    for (const jobseeker of jobseekersWithGrades) {
      const selectedApp = await InternshipApplication.findOne({ 
        jobseekerId: jobseeker._id, 
        status: 'selected' 
      });
      if (selectedApp) {
        jobseekersWithSelections.push(jobseeker);
      }
    }

    const autoMentorAssignments = jobseekersWithSelections.filter(js => {
      const mentor = js.profile.assignedMentor;
      return mentor && (
        mentor.email.includes('@skillsyncer.com') && 
        mentor.name.startsWith('Mentor ')
      );
    });

    // Find real mentors
    const realMentors = await User.find({
      $or: [{ role: 'mentor' }, { secondaryRoles: 'mentor' }],
      isActive: true,
      'mentorProfile.grade': { $in: ['A', 'B'] },
      email: { $not: /@skillsyncer\.com$/ }
    }).select('_id name email mentorProfile.grade mentorProfile.currentMentees mentorProfile.maxMentees');

    const gradeAMentors = realMentors.filter(m => m.mentorProfile?.grade === 'A');
    const gradeBMentors = realMentors.filter(m => m.mentorProfile?.grade === 'B');

    // Find auto-created mentors
    const autoCreatedMentors = await User.find({
      $or: [{ role: 'mentor' }, { secondaryRoles: 'mentor' }],
      email: { $regex: /@skillsyncer\.com$/ },
      name: { $regex: /^Mentor [A-Z] - / }
    });

    res.json({
      success: true,
      data: {
        jobseekersWithGrades: jobseekersWithGrades.length,
        jobseekersWithSelections: jobseekersWithSelections.length,
        jobseekersWithAutoMentors: autoMentorAssignments.length,
        realMentors: {
          total: realMentors.length,
          gradeA: gradeAMentors.length,
          gradeB: gradeBMentors.length
        },
        autoCreatedMentors: autoCreatedMentors.length,
        needsReassignment: autoMentorAssignments.length > 0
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
