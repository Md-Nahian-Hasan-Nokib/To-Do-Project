// Tasks the models never see in training. The tests measure accuracy on these.
const examples = (label, texts) => texts.map((text) => ({ text, label }));

export const HELD_OUT_CATEGORIES = [
  ...examples('Learning', ['Finish the chemistry homework', 'Study for the biology quiz', 'Submit the CSE project report', 'Read the lecture slides', 'Prepare for the final exam', 'Write the lab report for physics', 'Attend the statistics class', 'Revise for the midterm', 'পদার্থবিজ্ঞান পরীক্ষার জন্য পড়া', 'অ্যাসাইনমেন্ট শেষ করা']),
  ...examples('Work', ['Email the client the updated quote', 'Prepare slides for the team meeting', 'Fix the payment bug', 'Write the monthly report for my manager', 'Send the invoice to the client', 'Meeting with the marketing team', 'Review the code changes', 'অফিসের মিটিং']),
  ...examples('Health', ['Dentist appointment', 'Take vitamins', 'Go for a run', 'Book a doctor appointment', 'Do yoga for 20 minutes', 'Buy medicine from the pharmacy', 'ডাক্তারের কাছে যাওয়া']),
  ...examples('Shopping', ['Buy bread and butter', 'Order a new laptop bag', 'Get groceries for the week', 'Buy new shoes', 'Buy a gift for the wedding', 'ডিম কেনা']),
  ...examples('Finance', ['Pay the water bill', 'Pay the semester fee', 'Send money to my brother', 'Pay the phone bill', 'Check the bank balance', 'গ্যাস বিল দেওয়া']),
  ...examples('Home', ['Clean the bathroom', 'Wash the clothes', 'Cook lunch', 'Fix the broken chair', 'Take out the garbage', 'Vacuum the bedroom', 'রুম পরিষ্কার করা']),
  ...examples('Personal', ['Call my sister', 'Visit uncle', 'Plan a trip to Sylhet', 'Meet friends at the cafe', 'Wish Nadia happy birthday', 'Book train tickets', 'বাবাকে ফোন করা']),
];

export const HELD_OUT_TASK_TYPES = [
  ...examples('exam', ['Study for the chemistry final', 'Revise for the biology midterm', 'Prepare for the statistics quiz', 'Practice past papers for the test']),
  ...examples('assignment', ['Finish the chemistry assignment', 'Write the physics lab report', 'Complete the math homework', 'Submit the essay']),
  ...examples('presentation', ['Prepare slides for the demo', 'Make the presentation for class', 'Rehearse the seminar presentation']),
  ...examples('research', ['Write the literature review', 'Analyse the survey data', 'Write the thesis methodology']),
  ...examples('coding', ['Fix the bug in the login page', 'Build the website homepage', 'Write tests for the app']),
  ...examples('meeting', ['Meeting with the supervisor', 'Prepare the agenda for the team meeting']),
  ...examples('job', ['Apply for a job at Google', 'Update the CV and cover letter', 'Prepare for the internship interview']),
  ...examples('trip', ['Plan a trip to Sylhet', 'Book train tickets for the vacation', 'Pack for the trip']),
  ...examples('event', ['Organise the birthday party', 'Plan the farewell party']),
  ...examples('shopping', ['Buy groceries', 'Shop for new clothes']),
  ...examples('bill', ['Pay the water bill', 'Pay the semester fees']),
  ...examples('cleaning', ['Clean the kitchen', 'Tidy my room']),
  ...examples('moving', ['Move to the new apartment', 'Pack boxes for moving']),
  ...examples('health', ['Book a doctor appointment', 'Dentist checkup']),
  ...examples('fitness', ['Go for a run', 'Gym workout']),
  ...examples('cooking', ['Cook pasta for dinner', 'Bake a cake']),
  ...examples('document', ['Renew the passport', 'Apply for a student visa']),
];
