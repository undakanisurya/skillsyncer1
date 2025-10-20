const User = require('../models/User');
const JobseekerProfile = require('../models/JobseekerProfile');
const InternshipApplication = require('../models/InternshipApplication');
const Test = require('../models/Test');
const InternshipPosting = require('../models/InternshipPosting');
const { sendNotificationEmail } = require('./emailService');

/**
* Get mentor assignment for a specific job seeker, optionally for a selected application
 * @param {string} jobseekerId - The job seeker's user ID
* @param {string} [applicationId] - Optional InternshipApplication ID to scope selection
 * @returns {Promise<Object>} Result object with success status and data
 */
const getMentorAssignment = async (jobseekerId, applicationId) => {
  try {
    const jobseeker = await User.findById(jobseekerId).populate('profile.assignedMentor', 'name email mentorProfile');
    
    if (!jobseeker) {
      return {
        success: false,
        message: 'Job seeker not found'
      };
    }

    // Identify selected application (by id if provided, else latest selected)
    let selectedApplication = null;
    if (applicationId) {
      selectedApplication = await InternshipApplication.findOne({ _id: applicationId, jobseekerId })
        .populate('internshipId', 'title category')
        .lean();
    }
    if (!selectedApplication) {
      selectedApplication = await InternshipApplication.findOne({ jobseekerId, status: 'selected' })
        .sort({ updatedAt: -1 })
        .populate('internshipId', 'title category')
        .lean();
    }

    const mentorUser = jobseeker.profile?.assignedMentor || null;
    const mentor = mentorUser ? {
      id: mentorUser._id,
      name: mentorUser.name,
      email: mentorUser.email,
      grade: mentorUser.mentorProfile?.grade || null,
      companyName: mentorUser.company?.name || null
    } : null;

    return {
      success: true,
      jobseeker: {
        id: jobseeker._id,
        name: jobseeker.name,
        email: jobseeker.email,
        assignedMentor: jobseeker.profile?.assignedMentor,
        hasMentor: !!jobseeker.profile?.assignedMentor,
        profile: {
          grade: jobseeker.profile?.grade || null,
          mentorAssignmentDate: jobseeker.profile?.mentorAssignmentDate || null
        }
      },
      mentor,
      application: selectedApplication ? {
        id: selectedApplication._id,
        status: selectedApplication.status,
        internship: {
          id: selectedApplication.internshipId?._id || null,
          title: selectedApplication.internshipDetails?.title || selectedApplication.internshipId?.title || null,
          category: selectedApplication.internshipDetails?.category || selectedApplication.internshipId?.category || null,
          companyName: selectedApplication.internshipId?.companyName || null
        }
      } : null
    };
  } catch (error) {
    console.error('Error getting mentor assignment:', error);
    return {
      success: false,
      message: 'Error fetching mentor assignment',
      error: error.message
    };
  }
};

/**
 * Get all mentees for a specific mentor
 * @param {string} mentorId - The mentor's user ID
 * @returns {Promise<Object>} Result object with success status and mentees data
 */
const getMentorMentees = async (mentorId) => {
  try {
    const mentees = await User.find({ 'profile.assignedMentor': mentorId })
      .select('name email appliedAt lastLoginAt')
      .sort({ appliedAt: -1 });

    return {
      success: true,
      mentees: mentees.map(mentee => ({
        id: mentee._id,
        name: mentee.name,
        email: mentee.email,
        appliedAt: mentee.appliedAt,
        lastLoginAt: mentee.lastLoginAt
      }))
    };
  } catch (error) {
    console.error('Error getting mentor mentees:', error);
    return {
      success: false,
      message: 'Error fetching mentees',
      error: error.message
    };
  }
};

/**
 * Assign a mentor to a job seeker
 * @param {string} jobseekerId - The job seeker's user ID
 * @param {string} mentorId - The mentor's user ID
 * @returns {Promise<Object>} Result object with success status
 */
const assignMentor = async (jobseekerId, mentorId) => {
  try {
    // Verify job seeker exists
    const jobseeker = await User.findById(jobseekerId);
    if (!jobseeker) {
      return {
        success: false,
        message: 'Job seeker not found'
      };
    }

    // Verify mentor exists and has mentor role (primary or secondary)
    const mentor = await User.findById(mentorId);
    if (!mentor) {
      return {
        success: false,
        message: 'Mentor not found'
      };
    }

    const isMentorPrimary = mentor.role === 'mentor';
    const isMentorSecondary = Array.isArray(mentor.secondaryRoles) && mentor.secondaryRoles.includes('mentor');
    if (!isMentorPrimary && !isMentorSecondary) {
      return {
        success: false,
        message: 'User is not a mentor'
      };
    }

    // Check if mentor has capacity
    const currentMentees = await User.countDocuments({ 'profile.assignedMentor': mentorId });
    const maxMentees = mentor.mentorProfile?.maxMentees || 5;
    
    if (currentMentees >= maxMentees) {
      return {
        success: false,
        message: 'Mentor has reached maximum capacity'
      };
    }

    // Check if job seeker already has a mentor
    if (jobseeker.profile?.assignedMentor) {
      return {
        success: false,
        message: 'Job seeker already has an assigned mentor'
      };
    }

    // Assign mentor
    if (!jobseeker.profile) jobseeker.profile = {};
    jobseeker.profile.assignedMentor = mentorId;
    jobseeker.profile.mentorAssignmentDate = new Date();
    await jobseeker.save();

    // Update mentor's current mentee count
    if (!mentor.mentorProfile) {
      mentor.mentorProfile = {};
    }
    mentor.mentorProfile.currentMentees = currentMentees + 1;
    await mentor.save();

    return {
      success: true,
      message: 'Mentor assigned successfully',
      data: {
        jobseekerId: jobseeker._id,
        mentorId: mentor._id,
        jobseekerName: jobseeker.name,
        mentorName: mentor.name
      }
    };
  } catch (error) {
    console.error('Error assigning mentor:', error);
    return {
      success: false,
      message: 'Error assigning mentor',
      error: error.message
    };
  }
};

/**
 * Remove mentor assignment from a job seeker
 * @param {string} jobseekerId - The job seeker's user ID
 * @returns {Promise<Object>} Result object with success status
 */
const removeMentorAssignment = async (jobseekerId) => {
  try {
    const jobseeker = await User.findById(jobseekerId);
    
    if (!jobseeker) {
      return {
        success: false,
        message: 'Job seeker not found'
      };
    }

    if (!jobseeker.profile?.assignedMentor) {
      return {
        success: false,
        message: 'Job seeker does not have an assigned mentor'
      };
    }

    const mentorId = jobseeker.profile.assignedMentor;
    
    // Remove assignment
    jobseeker.profile.assignedMentor = undefined;
    await jobseeker.save();

    // Update mentor's current mentee count
    const mentor = await User.findById(mentorId);
    if (mentor && mentor.mentorProfile) {
      mentor.mentorProfile.currentMentees = Math.max(0, (mentor.mentorProfile.currentMentees || 0) - 1);
      await mentor.save();
    }

    return {
      success: true,
      message: 'Mentor assignment removed successfully'
    };
  } catch (error) {
    console.error('Error removing mentor assignment:', error);
    return {
      success: false,
      message: 'Error removing mentor assignment',
      error: error.message
    };
  }
};

// REMOVED: createDefaultMentor function - no longer auto-create placeholder mentors

/**
 * Check mentor availability for a specific category (only use existing approved mentors)
 * @param {string} category - Internship category
 * @returns {Promise<Object>} Result with mentor availability status
 */
async function ensureMinimumMentors(category, companyName = null) {
  try {
    // Check existing mentors for this category
    let query = {
      $or: [{ role: 'mentor' }, { secondaryRoles: 'mentor' }],
      isActive: true,
      'mentorProfile.categories': category,
      // Exclude auto-created placeholder mentors
      email: { $not: /@skillsyncer\.com$/ },
      name: { $not: /^Mentor [A-Z] - / }
    };
    const existingMentors = await User.find(query).select('mentorProfile.grade company.name');

    const filtered = companyName ? existingMentors.filter(m => m.company?.name === companyName) : existingMentors;
    const grades = filtered.map(m => m.mentorProfile?.grade).filter(Boolean);
    const hasGradeA = grades.includes('A');
    const hasGradeB = grades.includes('B');

    // Only use existing mentors - do not create new ones
    const success = hasGradeA && hasGradeB;

    return {
      success,
      hasMinimumMentors: hasGradeA && hasGradeB,
      createdMentors: [], // Never create mentors automatically
      existingMentors: filtered.length,
      message: success ? 'Mentor availability confirmed' : 'No approved mentors available for this category. Please ask admin to assign A/B grades to existing mentors.'
    };
  } catch (error) {
    console.error(`Error checking mentor availability for ${category}:`, error);
    return {
      success: false,
      message: 'Failed to check mentor availability',
      error: error.message
    };
  }
}

/**
 * Add jobseeker to assignment queue when no mentors available
 * @param {string} jobseekerId - Jobseeker ID
 * @param {string} grade - Jobseeker grade
 * @param {string} category - Internship category
 * @returns {Promise<Object>} Queue result
 */
async function addToAssignmentQueue(jobseekerId, grade, category) {
  try {
    const user = await User.findById(jobseekerId);
    if (!user) return { success: false, message: 'Jobseeker not found' };

    // Store queue information in user profile
    if (!user.profile) user.profile = {};
    user.profile.assignmentQueue = {
      grade,
      category,
      queuedAt: new Date(),
      status: 'pending'
    };
    await user.save();

    return {
      success: true,
      message: 'Mentors will be assigned shortly. Please stay connected.',
      queued: true
    };
  } catch (error) {
    console.error('Error adding to assignment queue:', error);
    return {
      success: false,
      message: 'Failed to add to queue',
      error: error.message
    };
  }
}

/**
 * Process assignment queue when mentors become available
 * @returns {Promise<Object>} Queue processing result
 */
async function processAssignmentQueue() {
  try {
    const queuedJobseekers = await User.find({
      role: 'jobseeker',
      'profile.assignmentQueue.status': 'pending'
    }).select('name email profile');

    const processed = [];
    const failed = [];

    for (const jobseeker of queuedJobseekers) {
      const queue = jobseeker.profile.assignmentQueue;
      if (!queue) continue;

      // Try to assign mentor
      const assignment = await findBestMentor(jobseeker._id, queue.grade);
      
      if (assignment.success) {
        const assigned = await assignMentor(jobseeker._id, assignment.mentor.id);
        if (assigned.success) {
          // Remove from queue
          jobseeker.profile.assignmentQueue = null;
          await jobseeker.save();
          
          processed.push({
            jobseekerId: jobseeker._id,
            mentorId: assignment.mentor.id,
            grade: queue.grade,
            category: queue.category
          });
        } else {
          failed.push({ jobseekerId: jobseeker._id, reason: assigned.message });
        }
      } else {
        failed.push({ jobseekerId: jobseeker._id, reason: assignment.message });
      }
    }

    return {
      success: true,
      processed: processed.length,
      failed: failed.length,
      details: { processed, failed }
    };
  } catch (error) {
    console.error('Error processing assignment queue:', error);
    return {
      success: false,
      message: 'Failed to process queue',
      error: error.message
    };
  }
}

/**
 * Find the best available mentor for a job seeker with enhanced load balancing
 * @param {string} jobseekerId - The job seeker's user ID
 * @param {string} preferredGrade - Preferred mentor grade (A or B)
 * @param {string} category - Internship category
 * @returns {Promise<Object>} Result object with success status and mentor data
 */
const findBestMentor = async (jobseekerId, preferredGrade = 'A', category = null) => {
  try {
    // Get job seeker extended profile and recent application to infer category
    const profile = await JobseekerProfile.findOne({ userId: jobseekerId });
    let targetCategory = category || profile?.internshipTitle || profile?.internshipType || null;
    if (!targetCategory) {
      // Try infer from the most recent application
      const recentApp = await InternshipApplication.findOne({ jobseekerId }).sort({ createdAt: -1 });
      if (recentApp?.internshipDetails?.title) targetCategory = recentApp.internshipDetails.title;
    }

    // Determine target grade strictly from test result (no ATS downgrade)
    let targetGrade = preferredGrade;

    // If application exists, restrict mentors to the internship's company
    let companyName = null;
    const selectedApp = await InternshipApplication.findOne({ jobseekerId, status: 'selected' })
      .sort({ updatedAt: -1 })
      .populate('internshipId', 'companyName employerId');
    if (selectedApp?.internshipId?.companyName) {
      companyName = selectedApp.internshipId.companyName;
    }

    // No category filtering - just match by grade

    // Fetch mentors with enhanced load balancing
    // Strictly match grade and exclude auto-created placeholder mentors
    let mentors = await User.find({
      $or: [ { role: 'mentor' }, { secondaryRoles: 'mentor' } ],
      isActive: true,
      'mentorProfile.grade': targetGrade,
      email: { $not: /@skillsyncer\.com$/ },
      name: { $not: /^Mentor [A-Z] - / }
    }).select('name email mentorProfile company.name');

    // Prefer explicitly graded mentors first to avoid employee users missing mentorProfile.grade
    mentors = mentors.filter(m => ['A','B'].includes(m.mentorProfile?.grade));

    // Filter by capacity only, then sort by load
    mentors = mentors.filter(m => {
      const current = m.mentorProfile?.currentMentees || 0;
      const max = m.mentorProfile?.maxMentees || 10;
      const capacityOk = current < max;
      const companyOk = companyName ? (m.company?.name === companyName) : true;
      return capacityOk && companyOk;
    }).sort((a, b) => {
      const aLoad = (a.mentorProfile?.currentMentees || 0) / (a.mentorProfile?.maxMentees || 10);
      const bLoad = (b.mentorProfile?.currentMentees || 0) / (b.mentorProfile?.maxMentees || 10);
      return aLoad - bLoad; // Least loaded first
    });

    // Fallback: if no same-company mentors, allow any company with same grade
    if (mentors.length === 0) {
      let anyCompanyMentors = await User.find({
        $or: [ { role: 'mentor' }, { secondaryRoles: 'mentor' } ],
        isActive: true,
        'mentorProfile.grade': targetGrade,
        email: { $not: /@skillsyncer\.com$/ },
        name: { $not: /^Mentor [A-Z] - / }
      }).select('name email mentorProfile company.name');

      anyCompanyMentors = anyCompanyMentors.filter(m => ['A','B'].includes(m.mentorProfile?.grade));

      anyCompanyMentors = anyCompanyMentors.filter(m => {
        const current = m.mentorProfile?.currentMentees || 0;
        const max = m.mentorProfile?.maxMentees || 10;
        return current < max;
      }).sort((a, b) => {
        const aLoad = (a.mentorProfile?.currentMentees || 0) / (a.mentorProfile?.maxMentees || 10);
        const bLoad = (b.mentorProfile?.currentMentees || 0) / (b.mentorProfile?.maxMentees || 10);
        return aLoad - bLoad;
      });

      mentors = anyCompanyMentors;
    }

    if (mentors.length === 0) {
      // No mentors available at all; queue instead of cross-grade fallback
      const queueResult = await addToAssignmentQueue(jobseekerId, targetGrade, targetCategory);
      return {
        success: false,
        message: `No approved mentors available for grade ${targetGrade}.`,
        needsQueue: true,
        queueResult
      };
    }

    const selectedMentor = mentors[0];
    return {
      success: true,
      mentor: {
        id: selectedMentor._id,
        name: selectedMentor.name,
        email: selectedMentor.email,
        grade: selectedMentor.mentorProfile.grade,
        companyName: selectedMentor.company?.name || null,
        currentMentees: selectedMentor.mentorProfile.currentMentees,
        maxMentees: selectedMentor.mentorProfile.maxMentees,
        loadRatio: (selectedMentor.mentorProfile.currentMentees || 0) / (selectedMentor.mentorProfile.maxMentees || 10)
      },
      assignedGrade: targetGrade,
      assignedCategory: targetCategory || null
    };
  } catch (error) {
    console.error('Error finding best mentor:', error);
    return {
      success: false,
      message: 'Error finding best mentor',
      error: error.message
    };
  }
};

/**
 * Compute grade from numeric score.
 * The test currently has a maximum of 80 points (8 questions × 10 points).
 * We grade by PERCENTAGE so this function works regardless of the max score.
 * A: >= 80%, B: 60% - 79.99%, else: null (no mentor)
 * @param {number} score - raw score obtained
 * @param {number} maxScore - maximum possible score (defaults to 80)
 */
function gradeFromScore(score, maxScore = 80) {
  if (typeof score !== 'number' || typeof maxScore !== 'number' || maxScore <= 0) return null;
  const percentage = (score / maxScore) * 100;
  if (percentage >= 80) return 'A';
  if (percentage >= 60) return 'B';
  return null; // Below 60 = no mentor (not passing)
}

/**
 * Balance mentee counts across mentors of same category and grade by reassigning lowest-impact mentees.
 */
async function balanceMentorsByCategoryAndGrade(category, grade) {
  // Fetch mentors in category+grade
  let mentors = await User.find({
    $or: [ { role: 'mentor' }, { secondaryRoles: 'mentor' } ],
    isActive: true,
    'mentorProfile.grade': grade
  }).select('name mentorProfile');

  mentors = mentors.filter(m => Array.isArray(m.mentorProfile?.categories) ? m.mentorProfile.categories.includes(category) : false);
  if (!mentors.length) return { success: true, changed: 0 };

  // Sort by current mentees
  mentors.sort((a, b) => (a.mentorProfile?.currentMentees || 0) - (b.mentorProfile?.currentMentees || 0));

  const min = mentors[0].mentorProfile?.currentMentees || 0;
  const max = mentors[mentors.length - 1].mentorProfile?.currentMentees || 0;
  if (max - min <= 1) return { success: true, changed: 0 };

  // Try moving one mentee from the most loaded to least loaded mentor
  const donor = mentors[mentors.length - 1];
  const receiver = mentors[0];

  // Find a mentee of donor in this category to move
  const candidateToMove = await User.findOne({
    'profile.assignedMentor': donor._id,
    'profile.grade': grade,
    $or: [
      { 'profile.preferredCategory': category },
      { 'profile.jobTitles': category }
    ]
  }).select('_id');

  if (!candidateToMove) return { success: true, changed: 0 };

  // Reassign
  await removeMentorAssignment(candidateToMove._id);
  await assignMentor(candidateToMove._id, receiver._id);

  return { success: true, changed: 1 };
}

/**
 * Validate assignments and raise alerts via return payload
 */
async function validateAssignments() {
  // Find categories from mentors' categories
  const mentors = await User.find({ $or: [ { role: 'mentor' }, { secondaryRoles: 'mentor' } ], isActive: true }).select('mentorProfile');
  const categoriesSet = new Set();
  mentors.forEach(m => (m.mentorProfile?.categories || []).forEach(c => categoriesSet.add(c)));

  const categories = Array.from(categoriesSet);
  const alerts = [];

  // Alert if a category exists without mentors
  categories.forEach(c => {
    const count = mentors.filter(m => (m.mentorProfile?.categories || []).includes(c)).length;
    if (count === 0) alerts.push(`No mentors for category ${c}`);
  });

  // Ensure no passed jobseeker remains unassigned if mentors exist in their category
  const unassigned = await User.find({
    role: 'jobseeker',
    'profile.grade': { $in: ['A', 'B'] },
    'profile.assignedMentor': { $in: [null, undefined] }
  }).select('name email profile');

  const unassignedIssues = [];
  for (const js of unassigned) {
    const cat = js.profile?.preferredCategory || null;
    if (!cat) continue;
    const hasMentor = mentors.some(m => (m.mentorProfile?.categories || []).includes(cat));
    if (hasMentor) unassignedIssues.push({ jobseekerId: js._id, name: js.name, email: js.email, category: cat });
  }

  return { success: true, alerts, unassignedIssues };
}

/**
 * Process test result: compute grade, assign mentor by category/grade with balancing, and notify
 */
async function processTestResult(jobseekerId, score, result) {
  try {
    if (result !== 'Passed') {
      return { success: true, grade: null, mentorAssigned: false };
    }

    const user = await User.findById(jobseekerId);
    if (!user) return { success: false, message: 'Jobseeker not found' };

    // Check if already has a mentor (prevent multiple assignments)
    if (user.profile?.assignedMentor) {
      return { 
        success: true, 
        grade: user.profile?.grade || null, 
        mentorAssigned: true, 
        message: 'Already has a mentor assigned' 
      };
    }

    // Compute grade and store on profile
    const computedGrade = gradeFromScore(score, 80);
    if (!user.profile) user.profile = {};
    user.profile.grade = computedGrade;

    // Check if job seeker has been selected for an internship
    const selectedApplication = await InternshipApplication.findOne({ 
      jobseekerId, 
      status: 'selected' 
    }).sort({ updatedAt: -1 });

    if (!selectedApplication) {
      // Job seeker passed the test but hasn't been selected for any internship yet
      await user.save();
      return { 
        success: true, 
        grade: computedGrade, 
        mentorAssigned: false, 
        message: 'Test passed! Mentor will be assigned once you are selected for an internship.' 
      };
    }

    // Determine category from selected application
    const category = user.profile?.preferredCategory || selectedApplication?.internshipDetails?.title || selectedApplication?.internshipDetails?.type || null;

    await user.save();

    // Find best mentor with enhanced load balancing
    const best = await findBestMentor(jobseekerId, computedGrade || 'B', category);
    
    if (!best.success) {
      if (best.needsQueue) {
        // Jobseeker added to queue
        return { 
          success: true, 
          grade: computedGrade, 
          mentorAssigned: false, 
          queued: true,
          message: best.queueResult?.message || 'No approved mentors available. Please ask admin to assign A/B grades to mentors for this category.'
        };
      }
      return { success: true, grade: computedGrade, mentorAssigned: false, message: best.message || 'No approved mentors available for assignment' };
    }

    // Assign mentor
    const assigned = await assignMentor(jobseekerId, best.mentor.id);
    if (!assigned.success) {
      return { success: true, grade: computedGrade, mentorAssigned: false };
    }

    // Balance after assignment within same category & grade
    if (best.assignedCategory) {
      await balanceMentorsByCategoryAndGrade(best.assignedCategory, best.assignedGrade);
    }

    // Notify mentor and jobseeker
    try {
      const mentor = await User.findById(best.mentor.id).select('name email');
      if (mentor?.email) {
        await sendNotificationEmail(
          mentor.email,
          'New Mentee Assigned',
          `<p>You have a new mentee: ${user.name} (Grade ${best.assignedGrade}).</p>`
        );
      }
      if (user?.email) {
        await sendNotificationEmail(
          user.email,
          'Mentor Assigned',
          `<p>Your mentor is ${mentor?.name || 'Mentor'} (Grade ${best.assignedGrade}).</p>`
        );
      }
    } catch (_) {}

    return { success: true, grade: computedGrade, mentorAssigned: true, mentor: best.mentor };
  } catch (error) {
    console.error('processTestResult error:', error);
    return { success: false, message: 'Processing failed', error: error.message };
  }
}

/**
 * Main function to assign mentor to jobseeker with all requirements
 * @param {string} jobseekerId - Jobseeker ID
 * @param {string} grade - Jobseeker grade (A, B, etc.)
 * @param {string} category - Internship category
 * @returns {Promise<Object>} Assignment result
 */
async function assignMentorToJobSeeker(jobseekerId, grade, category = null) {
  try {
    // Validate inputs
    if (!jobseekerId || !grade) {
      return { success: false, message: 'Jobseeker ID and grade are required' };
    }

    if (!['A', 'B', 'C', 'D'].includes(grade)) {
      return { success: false, message: 'Invalid grade. Must be A, B, C, or D' };
    }

    const user = await User.findById(jobseekerId);
    if (!user) return { success: false, message: 'Jobseeker not found' };

    // Check if already has a mentor
    if (user.profile?.assignedMentor) {
      return { 
        success: true, 
        message: 'Jobseeker already has a mentor assigned',
        mentorAssigned: true,
        mentorId: user.profile.assignedMentor
      };
    }

    // Check if job seeker has been selected for an internship
    const selectedApplication = await InternshipApplication.findOne({ 
      jobseekerId, 
      status: 'selected' 
    }).sort({ updatedAt: -1 });

    if (!selectedApplication) {
      return { 
        success: false, 
        message: 'Job seeker must be selected for an internship before mentor assignment' 
      };
    }

    // Update user profile with grade and category
    if (!user.profile) user.profile = {};
    user.profile.grade = grade;
    if (category) user.profile.preferredCategory = category;
    await user.save();

    // Find best mentor with enhanced load balancing
    const best = await findBestMentor(jobseekerId, grade, category);
    
    if (!best.success) {
      if (best.needsQueue) {
        return { 
          success: true, 
          mentorAssigned: false, 
          queued: true,
          message: best.queueResult?.message || 'No approved mentors available. Please ask admin to assign A/B grades to mentors for this category.'
        };
      }
      return { success: false, message: best.message || 'No approved mentors available for assignment' };
    }

    // Assign mentor
    const assigned = await assignMentor(jobseekerId, best.mentor.id);
    if (!assigned.success) {
      return { success: false, message: assigned.message };
    }

    // Balance after assignment
    if (best.assignedCategory) {
      await balanceMentorsByCategoryAndGrade(best.assignedCategory, best.assignedGrade);
    }

    // Notify both parties
    try {
      const mentor = await User.findById(best.mentor.id).select('name email');
      if (mentor?.email) {
        await sendNotificationEmail(
          mentor.email,
          'New Mentee Assigned',
          `<p>You have a new mentee: ${user.name} (Grade ${best.assignedGrade}).</p>`
        );
      }
      if (user?.email) {
        await sendNotificationEmail(
          user.email,
          'Mentor Assigned',
          `<p>Your mentor is ${mentor?.name || 'Mentor'} (Grade ${best.assignedGrade}).</p>`
        );
      }
    } catch (error) {
      console.error('Error sending notifications:', error);
    }

    return { 
      success: true, 
      mentorAssigned: true, 
      mentor: best.mentor,
      grade: best.assignedGrade,
      category: best.assignedCategory
    };
  } catch (error) {
    console.error('Error in assignMentorToJobSeeker:', error);
    return { success: false, message: 'Assignment failed', error: error.message };
  }
}

/**
 * Get assignment statistics for monitoring
 * @returns {Promise<Object>} Statistics about mentor assignments
 */
async function getAssignmentStatistics() {
  try {
    const mentors = await User.find({
      $or: [{ role: 'mentor' }, { secondaryRoles: 'mentor' }],
      isActive: true
    }).select('mentorProfile');

    const jobseekers = await User.find({
      role: 'jobseeker',
      'profile.grade': { $in: ['A', 'B', 'C', 'D'] }
    }).select('profile');

    const queued = await User.find({
      role: 'jobseeker',
      'profile.assignmentQueue.status': 'pending'
    }).select('profile');

    const stats = {
      totalMentors: mentors.length,
      totalJobseekers: jobseekers.length,
      assignedJobseekers: jobseekers.filter(js => js.profile?.assignedMentor).length,
      unassignedJobseekers: jobseekers.filter(js => !js.profile?.assignedMentor).length,
      queuedJobseekers: queued.length,
      mentorsByGrade: {},
      loadDistribution: []
    };

    // Group mentors by grade
    mentors.forEach(mentor => {
      const grade = mentor.mentorProfile?.grade || 'Unknown';
      if (!stats.mentorsByGrade[grade]) {
        stats.mentorsByGrade[grade] = 0;
      }
      stats.mentorsByGrade[grade]++;
    });

    // Calculate load distribution
    mentors.forEach(mentor => {
      const current = mentor.mentorProfile?.currentMentees || 0;
      const max = mentor.mentorProfile?.maxMentees || 10;
      const loadRatio = current / max;
      stats.loadDistribution.push({
        mentorId: mentor._id,
        grade: mentor.mentorProfile?.grade,
        currentMentees: current,
        maxMentees: max,
        loadRatio: Math.round(loadRatio * 100) / 100
      });
    });

    return { success: true, statistics: stats };
  } catch (error) {
    console.error('Error getting assignment statistics:', error);
    return { success: false, message: 'Failed to get statistics', error: error.message };
  }
}

/**
 * Process all selected jobseekers and assign mentors to them
 * @returns {Promise<Object>} Result object with success status and processing details
 */
const processSelectedJobseekers = async () => {
  try {
    console.log('🔄 Processing selected jobseekers for mentor assignment...');
    
    // Find all applications with 'selected' status
    const selectedApplications = await InternshipApplication.find({
      status: 'selected'
    }).populate('jobseekerId', 'name email profile');
    
    console.log(`📊 Found ${selectedApplications.length} selected applications`);
    
    if (selectedApplications.length === 0) {
      return {
        success: true,
        message: 'No selected jobseekers found',
        processed: 0,
        assigned: 0,
        alreadyAssigned: 0,
        failed: 0
      };
    }
    
    let processed = 0;
    let assigned = 0;
    let alreadyAssigned = 0;
    let failed = 0;
    
    for (const application of selectedApplications) {
      try {
        processed++;
        const jobseeker = application.jobseekerId;
        
        if (!jobseeker) {
          console.log(`⚠️  Jobseeker not found for application ${application._id}`);
          failed++;
          continue;
        }
        
        // Check if already has a mentor
        if (jobseeker.profile?.assignedMentor) {
          console.log(`✅ Jobseeker ${jobseeker.name} already has a mentor assigned`);
          alreadyAssigned++;
          continue;
        }
        
        // Get jobseeker's grade from profile or infer from test score
        let grade = jobseeker.profile?.grade;
        if (!grade) {
          // Try to get grade from test result
          const test = await Test.findOne({ applicationId: application._id });
          if (test && test.score) {
            grade = gradeFromScore(test.score, 80);
            // Update jobseeker profile with grade
            if (!jobseeker.profile) jobseeker.profile = {};
            jobseeker.profile.grade = grade;
            await jobseeker.save();
          } else {
            // Default to B grade if no test data
            grade = 'B';
            if (!jobseeker.profile) jobseeker.profile = {};
            jobseeker.profile.grade = grade;
            await jobseeker.save();
          }
        }
        
        // Get category from application or jobseeker profile
        let category = jobseeker.profile?.preferredCategory;
        if (!category && application.internshipDetails?.title) {
          // Infer category from internship title
          const title = application.internshipDetails.title.toLowerCase();
          if (title.includes('frontend') || title.includes('front-end') || title.includes('react') || title.includes('ui')) {
            category = 'Front-end Developer';
          } else if (title.includes('backend') || title.includes('back-end') || title.includes('node') || title.includes('api')) {
            category = 'Backend Developer';
          } else if (title.includes('data') || title.includes('analytics') || title.includes('ml') || title.includes('ai')) {
            category = 'Data Science';
          } else if (title.includes('mobile') || title.includes('android') || title.includes('ios')) {
            category = 'Mobile Development';
          } else {
            category = 'Software Development';
          }
          
          // Update jobseeker profile with category
          jobseeker.profile.preferredCategory = category;
          await jobseeker.save();
        }
        
        if (!category) {
          category = 'Software Development'; // Default category
        }
        
        console.log(`🎯 Assigning mentor to ${jobseeker.name} (Grade: ${grade}, Category: ${category})`);
        
        // Assign mentor
        const result = await assignMentorToJobSeeker(jobseeker._id, grade, category);
        
        if (result.success) {
          assigned++;
          console.log(`✅ Successfully assigned mentor to ${jobseeker.name}`);
        } else {
          failed++;
          console.log(`❌ Failed to assign mentor to ${jobseeker.name}: ${result.message}`);
        }
        
      } catch (error) {
        console.error(`❌ Error processing application ${application._id}:`, error.message);
        failed++;
      }
    }
    
    console.log(`📈 Processing complete: ${processed} processed, ${assigned} assigned, ${alreadyAssigned} already assigned, ${failed} failed`);
    
    return {
      success: true,
      message: `Processed ${processed} selected jobseekers`,
      processed,
      assigned,
      alreadyAssigned,
      failed
    };
    
  } catch (error) {
    console.error('Error processing selected jobseekers:', error);
    return {
      success: false,
      message: 'Error processing selected jobseekers',
      error: error.message
    };
  }
};

module.exports = {
  getMentorAssignment,
  getMentorMentees,
  assignMentor,
  removeMentorAssignment,
  findBestMentor,
  processTestResult,
  balanceMentorsByCategoryAndGrade,
  validateAssignments,
  // New functions
  assignMentorToJobSeeker,
  // Do not export creation helpers; we never auto-create mentors
  ensureMinimumMentors,
  addToAssignmentQueue,
  processAssignmentQueue,
  getAssignmentStatistics,
  processSelectedJobseekers
};
