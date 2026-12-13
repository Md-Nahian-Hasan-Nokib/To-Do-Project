// Training data for Daylight's built-in assistant. Each list is a set of example task titles
// for one label. Add examples here to teach the model new words; the tests measure its accuracy on
// tasks it has never seen.

const examples = (label, texts) => texts.map((text) => ({ text, label }));

// Category model: which list a task belongs in.
export const CATEGORY_EXAMPLES = [
  ...examples('Learning', [
    'Submit lab report', 'Finish physics assignment', 'Study for the math exam', 'Prepare for midterm', 'Read chapter 5 of the textbook',
    'Revise lecture notes', 'Complete the online quiz', 'Attend data structures class', 'Write the thesis introduction', 'Practice past exam papers',
    'Do calculus homework', 'Submit the project proposal to the course teacher', 'Group study session', 'Finish the research paper', 'Learn React hooks',
    'Watch the recorded lecture', 'Register for next semester courses', 'Meet my supervisor about the thesis', 'Prepare the class presentation slides', 'Solve programming problems',
    'পরীক্ষার প্রস্তুতি নেওয়া', 'অ্যাসাইনমেন্ট জমা দেওয়া', 'ক্লাস নোট পড়া', 'ল্যাব রিপোর্ট লেখা', 'হোমওয়ার্ক শেষ করা', 'কুইজের জন্য পড়া',
  ]),
  ...examples('Work', [
    'Send the weekly report to my manager', 'Team meeting with the client', 'Reply to work emails', 'Update the project timeline', 'Prepare the sales presentation',
    'Review pull requests', 'Fix the login bug', 'Call the client about the invoice', 'Schedule a meeting with the design team', 'Write the quarterly report',
    'Submit timesheet', 'Interview a candidate', 'Deploy the new release', 'Draft the job description', 'Office standup at 10',
    'Apply for the internship', 'Update my CV', 'Prepare for the job interview', 'Send the proposal to the client',
    'অফিসের রিপোর্ট পাঠানো', 'ক্লায়েন্টের সাথে মিটিং', 'বসকে ইমেইল করা', 'চাকরির আবেদন করা',
  ]),
  ...examples('Health', [
    'Doctor appointment', 'Take my medicine', 'Go to the gym', 'Morning run', 'Book a dentist appointment', 'Yoga class',
    'Drink more water', 'Get a blood test', 'Refill the prescription', 'Evening walk for 30 minutes', 'Eye checkup', 'Sleep before midnight',
    'Workout leg day', 'Meditate for ten minutes', 'Pick up medicine from the pharmacy',
    'ডাক্তার দেখানো', 'ওষুধ খাওয়া', 'জিমে যাওয়া', 'সকালে হাঁটা', 'রক্ত পরীক্ষা করানো',
  ]),
  ...examples('Shopping', [
    'Buy milk and eggs', 'Grocery shopping', 'Buy a birthday gift', 'Order new headphones online', 'Buy vegetables from the market',
    'Get rice and lentils', 'Buy a new phone charger', 'Pick up groceries', 'Order a book', 'Buy shoes for Eid', 'Shop for winter clothes',
    'Return the online order', 'Buy printer ink',
    'বাজার করা', 'দুধ কেনা', 'চাল আর ডাল কেনা', 'ঈদের জামা কেনা', 'সবজি কেনা',
  ]),
  ...examples('Finance', [
    'Pay the electricity bill', 'Pay rent', 'Pay the internet bill', 'Pay tuition fees', 'Transfer money to mom', 'Check my bank statement',
    'Pay the credit card bill', 'Send money with bKash', 'Make a monthly budget', 'Pay the gas bill', 'Renew the insurance', 'File the tax return',
    'Recharge my phone', 'Pay back the loan',
    'বিদ্যুৎ বিল দেওয়া', 'বাসা ভাড়া দেওয়া', 'বিকাশে টাকা পাঠানো', 'সেমিস্টার ফি দেওয়া', 'মোবাইল রিচার্জ করা',
  ]),
  ...examples('Home', [
    'Clean my room', 'Do the laundry', 'Wash the dishes', 'Cook dinner', 'Fix the leaking tap', 'Take out the trash',
    'Water the plants', 'Iron clothes', 'Vacuum the living room', 'Change the bed sheets', 'Organize the wardrobe', 'Call the plumber',
    'Clean the kitchen', 'Meal prep for the week',
    'ঘর পরিষ্কার করা', 'কাপড় ধোয়া', 'রান্না করা', 'থালাবাসন ধোয়া', 'গাছে পানি দেওয়া',
  ]),
  ...examples('Personal', [
    'Call mom', 'Call dad', 'Visit grandparents', 'Plan a trip to Cox’s Bazar', 'Plan the weekend trip', 'Book bus tickets',
    'Wish Rafi happy birthday', 'Write in my journal', 'Renew my passport', 'Meet friends for dinner', 'Plan the birthday party',
    'Reply to Sara’s message', 'Watch a movie with family', 'Get a haircut', 'Apply for the national ID card',
    'আম্মুকে ফোন করা', 'বন্ধুর জন্মদিনে শুভেচ্ছা জানানো', 'নানুর বাসায় যাওয়া', 'বন্ধুদের সাথে দেখা করা', 'ঘুরতে যাওয়ার পরিকল্পনা',
  ]),
];

// Task-type model: what kind of work a task is, for suggesting steps.
export const TASK_TYPES = {
  exam: {
    examples: ['Study for the math exam', 'Prepare for the physics midterm', 'Final exam preparation', 'Revise for the quiz', 'Prepare for the viva', 'Practice for the test', 'পরীক্ষার প্রস্তুতি', 'ফাইনাল পরীক্ষার জন্য পড়া'],
    steps: ['List every topic the exam covers', 'Collect notes, slides and past papers', 'Make a day-by-day revision plan', 'Revise the hardest topics first', 'Solve at least one past paper under time limits', 'Review mistakes and weak topics the day before'],
  },
  assignment: {
    examples: ['Submit lab report', 'Finish the assignment', 'Write the homework solutions', 'Complete the problem set', 'Write the essay', 'Finish the term paper', 'অ্যাসাইনমেন্ট জমা দেওয়া', 'ল্যাব রিপোর্ট লেখা'],
    steps: ['Read the instructions and marking criteria', 'Gather data, sources or lab results', 'Write a rough outline', 'Write the first full draft', 'Check formatting, references and the word count', 'Submit it and keep a copy of the confirmation'],
  },
  presentation: {
    examples: ['Prepare the class presentation', 'Make slides for the project demo', 'Present the research findings', 'Create the pitch deck', 'Prepare the seminar talk', 'প্রেজেন্টেশনের স্লাইড বানানো'],
    steps: ['Decide the three main points to get across', 'Draft the slide outline', 'Build the slides with visuals', 'Write short speaker notes', 'Rehearse out loud and time it', 'Check the projector, laptop and files beforehand'],
  },
  research: {
    examples: ['Write the thesis chapter', 'Literature review for the research paper', 'Collect data for the survey', 'Write the project proposal', 'Analyse the experiment results', 'থিসিসের কাজ করা'],
    steps: ['Write down the research question', 'Find and read the key papers', 'Take structured notes with citations', 'Collect or analyse the data', 'Write the section draft', 'Get feedback from your supervisor'],
  },
  coding: {
    examples: ['Build the login page', 'Fix the bug in the app', 'Finish the programming project', 'Deploy the website', 'Write unit tests for the API', 'Learn React hooks', 'Set up the database'],
    steps: ['Write down what “done” looks like', 'Break the work into small pieces', 'Build the first piece and run it', 'Write or update tests', 'Commit and push your changes', 'Review, then deploy or submit'],
  },
  meeting: {
    examples: ['Team meeting with the client', 'Schedule a meeting with the supervisor', 'Prepare for the one-on-one', 'Project kickoff meeting', 'Group meeting for the project', 'ক্লায়েন্টের সাথে মিটিং'],
    steps: ['Set the goal of the meeting', 'Share an agenda with everyone', 'Prepare the documents or numbers you need', 'Take notes during the meeting', 'Send a summary with action items'],
  },
  job: {
    examples: ['Apply for the internship', 'Update my CV', 'Prepare for the job interview', 'Write a cover letter', 'Apply for the software engineer job', 'চাকরির আবেদন করা'],
    steps: ['Read the job post and note the key requirements', 'Tailor your CV to the role', 'Write a short cover letter', 'Ask someone to review both', 'Submit the application', 'Note the date and follow up in a week'],
  },
  trip: {
    examples: ['Plan a trip to Cox’s Bazar', 'Plan the weekend trip', 'Book bus tickets to Sylhet', 'Plan the family vacation', 'Prepare for the tour', 'ঘুরতে যাওয়ার পরিকল্পনা', 'সিলেট ভ্রমণের পরিকল্পনা'],
    steps: ['Fix the dates and budget', 'Book transport', 'Book a place to stay', 'Plan what to see each day', 'Pack clothes, chargers and documents', 'Share the plan with family or friends'],
  },
  event: {
    examples: ['Plan the birthday party', 'Organise the farewell event', 'Arrange the iftar party', 'Plan the wedding gift', 'Organise the club event', 'জন্মদিনের পার্টির আয়োজন'],
    steps: ['Fix the date, place and budget', 'Make the guest list', 'Send invitations', 'Arrange food and decorations', 'Confirm everything the day before'],
  },
  shopping: {
    examples: ['Grocery shopping', 'Buy groceries for the week', 'Shop for Eid clothes', 'Buy things for the new room', 'Buy vegetables from the market', 'বাজার করা', 'ঈদের কেনাকাটা'],
    steps: ['Check what you already have', 'Write the shopping list', 'Set a budget', 'Buy the items', 'Put everything away'],
  },
  bill: {
    examples: ['Pay the electricity bill', 'Pay rent', 'Pay tuition fees', 'Pay the internet bill', 'Pay the credit card bill', 'বিদ্যুৎ বিল দেওয়া', 'বাসা ভাড়া দেওয়া'],
    steps: ['Find the bill and check the amount', 'Check the due date', 'Pay it online or by mobile banking', 'Save the receipt or transaction ID'],
  },
  cleaning: {
    examples: ['Clean my room', 'Deep clean the kitchen', 'Organise the wardrobe', 'Clean the house before guests', 'Tidy the desk', 'ঘর পরিষ্কার করা'],
    steps: ['Clear and put away clutter', 'Dust surfaces from top to bottom', 'Clean the floor', 'Take out the trash', 'Put clean things back in place'],
  },
  moving: {
    examples: ['Move to the new flat', 'Shift to the new hostel', 'Pack for moving house', 'Move my things to the new room', 'নতুন বাসায় ওঠা'],
    steps: ['Book a van or helpers', 'Pack one room at a time and label boxes', 'Update your address where needed', 'Clean the old place', 'Unpack the essentials first'],
  },
  health: {
    examples: ['Doctor appointment', 'Book a dentist appointment', 'Get a blood test', 'Eye checkup', 'Visit the doctor about the fever', 'ডাক্তার দেখানো'],
    steps: ['Book the appointment', 'Write down symptoms and questions', 'Bring previous reports and prescriptions', 'Go to the appointment', 'Buy any medicine and follow the advice'],
  },
  fitness: {
    examples: ['Go to the gym', 'Start running every morning', 'Workout leg day', 'Train for the 5k run', 'Start doing yoga', 'জিমে যাওয়া', 'সকালে দৌড়ানো'],
    steps: ['Pick the days and times', 'Prepare clothes and water', 'Warm up for 5–10 minutes', 'Do the main workout', 'Stretch and note your progress'],
  },
  cooking: {
    examples: ['Cook dinner for the family', 'Meal prep for the week', 'Bake a birthday cake', 'Cook biryani', 'Make lunch for tomorrow', 'রান্না করা', 'বিরিয়ানি রান্না করা'],
    steps: ['Choose the recipe', 'Check and buy the ingredients', 'Prepare and chop everything', 'Cook', 'Clean up the kitchen'],
  },
  document: {
    examples: ['Renew my passport', 'Apply for the national ID card', 'Get the birth certificate', 'Renew the driving licence', 'Apply for a visa', 'পাসপোর্ট নবায়ন করা'],
    steps: ['Check the requirements and fees online', 'Collect the documents and photos', 'Fill in the application form', 'Pay the fee and book an appointment', 'Submit and keep the receipt'],
  },
};

/**
 * Typical effort for each task type, used when a task has no estimate of its own:
 * minutes of work, and how long before the deadline a reminder helps (minutes, one of the app's
 * reminder choices). An exam needs a reminder the day before; a meeting, just before it starts.
 */
export const TASK_TYPE_HINTS = {
  exam: { minutes: 180, reminder: 1440 },
  assignment: { minutes: 120, reminder: 1440 },
  presentation: { minutes: 120, reminder: 1440 },
  research: { minutes: 120, reminder: 1440 },
  coding: { minutes: 90, reminder: 60 },
  meeting: { minutes: 60, reminder: 15 },
  job: { minutes: 60, reminder: 1440 },
  trip: { minutes: 60, reminder: 1440 },
  event: { minutes: 60, reminder: 60 },
  shopping: { minutes: 45, reminder: 60 },
  bill: { minutes: 15, reminder: 1440 },
  cleaning: { minutes: 45, reminder: 60 },
  moving: { minutes: 180, reminder: 1440 },
  health: { minutes: 60, reminder: 60 },
  fitness: { minutes: 60, reminder: 30 },
  cooking: { minutes: 45, reminder: 30 },
  document: { minutes: 60, reminder: 1440 },
};
export const DEFAULT_TASK_MINUTES = 30;

export const TASK_TYPE_EXAMPLES = Object.entries(TASK_TYPES).flatMap(([type, { examples: texts }]) => examples(type, texts));

// Steps for a task the model can't place: still a useful way to start.
export const GENERIC_STEPS = ['Write down what “done” looks like', 'List what you need', 'Do the first small part', 'Check the result', 'Finish and mark it done'];
