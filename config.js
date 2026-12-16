module.exports = {
  deptName: "Los Santos Police Department",
  brandName: "Law Enforcement",
  discordInvite: "https://discord.gg/PjFbAhz6B",
  discordLabel: "discord.gg/LeCoinRP | Police Department",

  divisions: [
    {
      name: "Recruitment & Employment Division",
      image: "/assets/divisions/recruitment.png",
      description: "Handles cadet intake, background investigations, academy onboarding, and officer recruitment."
    },
    {
      name: "Administrative Services Bureau",
      image: "/assets/divisions/admin-services.png",
      description: "Oversees department records, policy compliance, fleet logistics, and command administration."
    },
    {
      name: "Valley Traffic Division",
      image: "/assets/divisions/medical.png",
      description: "Enforces traffic laws, investigates major collisions, and maintains roadway safety across Los Santos."
    },
    {
      name: "Human Resources Bureau",
      image: "/assets/divisions/hr.jpg",
      description: "Manages officer welfare, LOA coordination, promotions, and personnel standards."
    },
    {
      name: "Internal Affairs Division",
      image: "/assets/divisions/internal-affairs.png",
      description: "Ensures integrity, investigates misconduct, and upholds LSPD accountability."
    }
  ],

  ranks: [
    { key: "po1",    name: "Police Officer I",    short: "PO-I",   emojiId: "1366757667867066419" },
    { key: "po2",    name: "Police Officer II",   short: "PO-II",  emojiId: "1369340435482415184" },
    { key: "po3",    name: "Police Officer III",  short: "PO-III", emojiId: "1369340729125769247" },
    { key: "slo",    name: "Senior Lead Officer", short: "SLO",    emojiId: "1366757529316626442" },
    { key: "sgt1",   name: "Sergeant I",          short: "SGT-I",  emojiId: "1369339980589043823" },
    { key: "sgt2",   name: "Sergeant II",         short: "SGT-II", emojiId: "1366757516414947420" },
    { key: "lt",     name: "Lieutenant",          short: "LT",     emojiId: "1366757549872775221" },
    { key: "cpt",    name: "Captain",             short: "CPT",    emojiId: "1366757556684460082" },
    { key: "cmd",    name: "Commander",           short: "CMD",    emojiId: "1366757563168850010" },
    { key: "dchief", name: "Deputy Chief",        short: "D/CHF",  emojiId: "1366757569531609189" },
    { key: "chief",  name: "Chief of Police",     short: "COP",    emojiId: "1366757584815652985" }
  ],

  activities: [
    "General Patrol",
    "Traffic Enforcement",
    "Warrant Service",
    "Investigations / Detective Work",
    "SWAT / Tactical Operation",
    "Training / Field Supervision",
    "Dispatch / Desk Duty",
    "Other"
  ],
  statuses: ["Completed", "Ongoing", "Pending Review"],
  applicationQuestions: [
    { id: "q_name", label: "Character Full Name & Age", placeholder: "e.g. John Miller, 26", type: "text" },
    { id: "q_discord", label: "In-Game Phone / Availability (Hours per week)", placeholder: "e.g. 15-20 hours/week (EU/NA)", type: "text" },
    { id: "q_exp", label: "Previous Law Enforcement / RP Experience", placeholder: "Describe your prior experience...", type: "textarea" },
    { id: "q_why", label: "Why do you want to join the Los Santos Police Department?", placeholder: "Explain your motivation and goals...", type: "textarea" },
    { id: "q_scenario", label: "Scenario: A suspect flees a traffic stop and crashes. What do you do?", placeholder: "Detail your response step-by-step...", type: "textarea" }
  ],
  supervisorRanks: ["sgt1", "sgt2", "lt", "cpt", "cmd", "dchief", "chief"]
};
