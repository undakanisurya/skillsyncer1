const cron = require('node-cron');
const { processAssignmentQueue } = require('./mentorAssignment');

/**
 * Initialize scheduled jobs for mentor assignment system
 */
function initializeScheduler() {
  console.log('🕐 Initializing mentor assignment scheduler...');

  // Process assignment queue every 5 minutes
  cron.schedule('*/5 * * * *', async () => {
    try {
      console.log('🔄 Processing mentor assignment queue...');
      const result = await processAssignmentQueue();
      
      if (result.success && result.processed > 0) {
        console.log(`✅ Processed ${result.processed} queued assignments`);
        if (result.failed > 0) {
          console.log(`⚠️  ${result.failed} assignments failed`);
        }
      } else if (result.success) {
        console.log('ℹ️  No queued assignments to process');
      } else {
        console.error('❌ Error processing assignment queue:', result.message);
      }
    } catch (error) {
      console.error('❌ Scheduler error processing queue:', error.message);
    }
  }, {
    scheduled: true,
    timezone: "UTC"
  });

  // Process queue immediately on startup
  setTimeout(async () => {
    try {
      console.log('🚀 Running initial queue processing...');
      const result = await processAssignmentQueue();
      if (result.success) {
        console.log(`✅ Initial queue processing completed: ${result.processed} processed, ${result.failed} failed`);
      }
    } catch (error) {
      console.error('❌ Error in initial queue processing:', error.message);
    }
  }, 10000); // Wait 10 seconds after startup

  // Process selected jobseekers periodically (assign mentors + email)
  cron.schedule('*/10 * * * *', async () => {
    try {
      console.log('🔄 Processing selected jobseekers for mentor assignment...');
      const { processSelectedJobseekers } = require('./mentorAssignment');
      const result = await processSelectedJobseekers();
      if (result && result.success) {
        console.log(`📈 Selected processing: processed=${result.processed} assigned=${result.assigned} alreadyAssigned=${result.alreadyAssigned} failed=${result.failed}`);
      } else {
        console.log('ℹ️  No selected jobseekers to process or operation returned no result');
      }
    } catch (error) {
      console.error('❌ Scheduler error processing selected jobseekers:', error.message);
    }
  }, {
    scheduled: true,
    timezone: "UTC"
  });

  console.log('✅ Mentor assignment scheduler initialized');
}

module.exports = {
  initializeScheduler
};
