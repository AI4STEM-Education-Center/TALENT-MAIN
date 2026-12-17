# Changelog

## v0.0.35 - 2026-12-18

- Updated student post-survey compensation notices, pop-ups, emails, and admin settings to refer directly to the post-survey compensation form, added durable automatic post-completion emails containing the compensation form link (with idempotent backfill for earlier submissions), and added an administrator CSV export of students eligible for post-survey compensation verification.

## v0.0.34 - 2026-12-18

- Added a unified administrator student activity timeline and post-quiz session replay filter so staff and researchers can inspect a student's quizzes, recommendations, coach chats, simulations, surveys, and session replays in one view.
- Added Study Period 3 post-surveys, optional completed-quiz eligibility filtering for student post-surveys and post-survey emails, and per-survey follow-up interview signup links with optional dollar compensation displayed in survey page notices, post-survey emails, and post-completion pop-ups.

## v0.0.33 - 2026-12-04

- Improved timestamps across administrator, teacher, and student pages to display in each viewer's own browser time zone with its short zone label (for example `9:05 AM EST` or `6:05 AM PST`), replacing the previous mix of UTC and Eastern times, and added times to quiz open and close badges.
- Improved alternative quiz variant generation to recover from model refusals and retry affected questions instead of failing the batch.

## v0.0.32 - 2026-11-27

- Added a guided post-quiz review workflow with a reformed wrong-answer coach, thoughts-first diagnostics, interactive resource and practice cards with interaction tracking, and a unified quiz launcher supporting official and alternative question opt-out.
- Added the end-to-end Wrong Answer Coach workflow backed by the Decisions API, with inline Step 2 diagnostic coaching, restored speech-to-text voice input, full choice and result display, and drawer styling refinements.
- Improved alternative quiz and Coach variant generation with cached calibration samples, 6-version Coach generation, unbatched drafts, clickable Check 2 runs, and stricter practice feedback and math delimiter prompts.
- Expanded administrator chat transcripts to hydrate and display full material, diagnostic, practice, and simulation cards collapsed by default with click-to-expand and pop-up viewer controls, and granted research scientists read-only access to coach sessions.
- Improved page scroll stability by containing screen-reader-only labels inside scroll panes.
- Refreshed validated production and development dependency sets across AWS SDK, OpenAI, Lucide, Nodemailer, Signature Pad, Tailwind Merge, and Vitest.

## v0.0.31 - 2026-11-20

- Added real-time speech-to-text voice input across assistant surfaces with administrator settings and usage reporting, per-student knowledge tracing with starter thinking prompts, an AI Config payload fix, and same-origin microphone access in the Permissions-Policy header.
- Updated AI Config model placeholder examples to the GPT-6 generation.
- Improved assistant replies, administrator chat transcripts, and quiz result summaries to render inline and display LaTeX math equations while preserving code blocks, links, and currency values.
- Expanded the student Study assistant and wrong-answer coach to proactively recommend relevant course materials, simulations, and practice questions.
- Improved alternative quiz version generation with a calibration preview modal, per-question batch revisions, quality guards, and teacher and administrator completion and review-reminder notifications.
- Refreshed production and development dependencies and patched the `effect` ReDoS security advisory (`CVE-2026-121707` / `GHSA-7589-6fvf-x4pw`) across both the lockfile and the runtime Docker image.
- Improved CI validation speed with per-worker SQLite test databases, parallel test execution, fast test password hashing, and parallel CI jobs.

## v0.0.30 - 2026-11-06

- Expanded research scientist access to compose, test, schedule, send, and cancel research emails, with student recipient filters for minimum learning material and simulation usage, counted together or separately.
- Added consent-based student session recording and administrator replay for simulation, learning material, and quiz views, with separate playback for each area and improved simulation pop-up navigation.
- Added a per-question coach chat for students reviewing wrong answers.
- Improved alternative-version practice so completed runs are recorded as quiz retakes, with an option to skip correct questions and recommendations after submission.
- Added administrator controls to disable a class and pause platform access for students whose classes are all disabled.
- Improved the student usage records Clear button so it resets the filter fields, and improved live API verification by allowing the CI runner through Cloudflare.
- Improved the research email minimum student usage filter so it counts each student's recorded learning material and simulation time, instead of treating every student as having no usage and skipping them.
- Added an interview email option to invite students who agreed to the IRB consent form but declined an interview there and did not opt in on the pre-survey, with its own email version, for administrators and research scientists.

## v0.0.29 - 2026-10-30

- Added learning material views to the administrator student usage records, listing each time a student opened a material with whether it was recommended after a quiz (including the page range) or self-directed, along with reading time, pages viewed, clicks, and PDF opens, with links between these individual views and the learning resource engagement summary.
- Improved how student usage records show simulation sessions and material views that are not tied to a class, naming the Simulations or Course Materials library they were opened from (or why no class was recorded) and listing the student's current classes, instead of the misleading "Outside a class".

## v0.0.28 - 2026-10-30

- Added an administrator option to exclude a class from research, so its students and teacher are no longer prompted for the IRB consent form, the IRB re-consent request, or the pre- and post-surveys once every class they belong to is excluded, while keeping consent records and survey answers already on file.

## v0.0.27 - 2026-10-30

- Added a compensation email for researchers to thank students who completed the Period 1 or Period 2 post-survey (or both) and invite them to reply to arrange their compensation, automatically skipping students an earlier compensation email already reached.
- Refreshed production dependencies to patch the undici and brace-expansion security advisories.

## v0.0.26 - 2026-10-23

- Improved the end-of-quiz summary to automatically open the first available simulation, while respecting dismissal as recommendations refresh.
- Expanded administrator oversight of teacher quizzes with alternative-version generation and review, keeping standalone exams under the source teacher’s ownership.
- Added inspection of saved alternative versions, including questions, answer keys, worked solutions, and independent verification.
- Added administrator tools to copy processed learning materials from a teacher's class into the global material pool, one at a time or for a whole class.
- Refreshed the validated production and development dependency sets, including the PDFium 3 PDF renderer and the React Doctor CI scanner.

## v0.0.25 - 2026-10-16

- Added a research scientist account type with read-only access to administrator data pages, statistics, and research exports, with research ZIP and CSV downloads recorded in the system log.
- Improved sign-up with a single invite-code field, and expanded administrator invite codes so each code creates either a teacher or a research scientist account.
- Improved student simulations so they open in a pop-up from quiz results, past results, and the simulations library, with class and quiz statistics showing where each simulation was opened.
- Added study periods for research post-surveys, with an optional mandatory in-app post-survey for participants and a re-consent prompt for students who previously declined the study.
- Added tracking of how students use recommended and library learning materials, including opens, time spent, and clicks, with an administrator engagement report and research export.

## v0.0.24 - 2026-10-09

- Added a complete research dataset export for administrators as a ZIP of CSV files.
- Added the option to send research interview and post-survey emails to specific people by email or user ID, while still respecting interview consent and skipping people who already finished the survey.
- Refreshed the validated production and development dependency sets, including Next.js 16.4 and the React Doctor CI scanner.

## v0.0.23 - 2026-10-02

- Added read-only administrator previews of teachers' uploaded quizzes, with teacher identity and search filters in the simulation dashboard.
- Expanded administrator simulation management with generation, retries, and versioned editing for both pool and teacher quizzes.
- Expanded administrator oversight with all-class statistics, per-quiz performance, individual student statistics, and detailed attempt reviews.
- Added searchable, paginated student usage records for completed quizzes, unfinished quizzes, practice attempts, and simulation sessions, including archived results whose original accounts or content have been removed.
- Improved student AI access so summaries and study recommendations remain available independently of research consent, while research diagnostics and simulation telemetry remain consent-gated.
- Improved guardrail diagnostics with a real-content moderation test and removed an incorrect Cloudflare provider warning.
- Improved assistant discovery with a prominent Study and Teaching assistant button in the sidebar.
- Improved research emails with separate post-survey and interview pages, distinct student and teacher versions, interview invitations limited to people who agreed to an interview, and per-version recipient counts and previews.
- Refreshed the validated production and development dependency sets.

## v0.0.22 - 2026-09-25

- Added class syllabus upload with AI extraction of course details and dated schedule items, teacher editing and re-uploads, a read-only student view, and a syllabus skill for the chat assistants.
- Added pre/post research surveys built from uploaded PDFs, a mandatory pre-survey for IRB participants, a research participant pool with CSV export, and scheduled research emails with single-use post-survey links.
- Adopted the PROJECT00015294 consent forms with a UGA ID and a four-way interview recording choice.
- Added teacher-reviewed alternative quiz practice, generated as rounds of verified drafts that can be approved as alternates or saved as standalone exams.
- Added preparation modules for organizing class quizzes, question reordering, and quiz duplication.
- Added reusable key concepts from description agents and visual practice previews.
- Added export and import of the full AI configuration as JSON for moving setups between environments.
- Grouped the administrator sidebar into collapsible folders.
- Improved security by hardening access boundaries, and split the quiz editor and assistant into smaller, tested pieces.
- Improved reliability: practice previews are deferred, AI retries are throttled, the research contact email is confirmed before follow-ups, the post-deploy API check clears the new consent gate, and the production host now reclaims Docker disk space nightly.
- Refreshed the validated production and development dependency sets.

## v0.0.21 - 2026-09-11

- Added AI guardrails end to end: untrusted text is fenced, free content moderation, jailbreak and off-topic checks, an administrator panel with enforcement switched on, per-check model assignments, and user feedback on flagged content.
- Added connection testing for guardrail and moderation assignments, with plain explanations when a moderation model cannot run at all.
- Added conversational simulation editing with named version branches, and a single edit mode that saves text and formula changes in one batch.
- Improved the simulation editor with a streaming chat that sends on Enter, previews that fit their frame, usable inline controls, a panel readable without side-scrolling, and real error messages in place of an HTML parse failure.
- Added a student materials library and a class-scoped simulations page.
- Added a teacher quiz preview that shows a quiz exactly as students see it.
- Added 5-point ratings on AI-generated content, gathered in one panel with CSV export.
- Added result-ingestion tokens minted in the web interface, alerts for revoked-token leaks, and editable email templates with a receiver preview.
- Added a three-tier pressure-test harness with capacity sizing and simplified live API testing.
- Improved reliability: startup connection failures retry, the post-deploy API check is stable, out-of-order material uploads finalize correctly, and page renders are stored as WebP.
- Improved chat panel gestures and rebuilt the frontend.
- Improved readability across the repository through a formatting, typed-error, and dead-code removal pass.
- Fixed the exam-result consent gate to key on the user record rather than the student record.
- Refreshed the validated production and development dependency sets and cleared outstanding security alerts.

## v0.0.20 - 2026-08-28

- Added student and teacher AI chat assistants with streaming replies, file attachments, per-tool administrator configuration, and an answer key gated behind quiz availability.
- Added persistent chat transcripts with a per-user history window and an administrator conversation browser.
- Moved the assistant into the dashboard sidebar as a movable, resizable panel and unblocked stalled conversations.
- Added configurable AI thinking levels, now selected per use case, and an OpenAI Responses transport that falls back automatically when a gateway refuses it.
- Added administrator-issued teacher registration codes with usage limits and expiry, validated during teacher self-registration.
- Improved dashboard accessibility, hook correctness, and build configuration through a React Doctor remediation pass.
- Refreshed the validated production and development dependency sets.

## v0.0.19 - 2026-08-21

- Added signed CloudFront delivery for PDFs and images, with isolated development and production storage paths and browser-safe CORS for PDF figure cropping.
- Expanded simulations with learner feedback, revision workflows, interaction telemetry, and live-version refreshes so students receive the latest available revision.
- Added research-consent workflows, consent exports, database document-backup management, and whole-machine resource monitoring for administrators.
- Expanded grading, learning-material, content-organization, teacher-insight, account, and messaging workflows.
- Improved Safari login persistence and added remembered sessions.
- Hardened quiz, upload, storage, and dependency security, including safer recovery and deployment tooling for the replacement server.

## v0.0.18 - 2026-07-31

- Improved roster emails, invitation workflows, student class discovery, and the default visual theme.
- Expanded teacher-managed simulations and exposed more AI generation timing and token metrics.
- Isolated object-storage paths and added administrator quiz deletion safeguards.
- Personalized and clarified the hosted user guide.

## v0.0.17 - 2026-07-24

- Added the interactive simulation platform, versioned artifact lifecycle, student interaction telemetry, and teacher simulation analytics.
- Expanded administrator operations with reporting, batch quiz import, AI configuration, and richer quiz-authoring workflows.
- Added end-to-end AI generation metrics across supported providers and model configurations.
- Upgraded the application runtime and database tooling while making CI and container builds faster and more reliable.

## v0.0.16 - 2026-07-03

- Added roster CSV workflows, student record editing, clearer statistics navigation, and dark-mode refinements.
- Added per-error misconception tagging and stronger safety checks for the concept catalog.
- Separated background job queues into their own database for safer, more reliable processing.
- Hardened application security and expanded operational documentation.

## v0.0.15 - 2026-06-19

- Added streamed AI responses plus first-token timing, token usage, and local-model image support.
- Added WebDAV database backups, per-request AI timeouts, and refinements to administrator email and PDF review workflows.
- Added per-class quiz settings, expanded teacher statistics, and more holistic learning recommendations.
- Added question-figure support and refreshed the quiz and recommendation interfaces.

## v0.0.14 - 2026-06-14

- Teachers and students can now message each other directly, with email notifications when a new message arrives.
- Students see an in-app notifications badge highlighting new messages and activity.
- Teacher email sending now respects a daily quota to avoid accidental over-sending.
- Faster, more reliable dashboards from a move to server-rendered pages and streamlined Docker/CI builds.
- Security, accessibility, and stability fixes across the app.

## v0.0.13 - 2026-06-12

- Quiz answer choices can now be images, not just text — pulled in automatically when extracting quizzes from PDFs.

## v0.0.12 - 2026-06-11

- Generate quizzes automatically from uploaded PDFs, with a review screen to check and refine the extracted questions before they go live.
- Quiz pools: organize quizzes by topic with topic labels, group them by user, and edit pool entries inline.
- Personalized learning-material recommendations after a quiz, generated in two steps for closer matches.
- Redesigned quiz review and exam-results screens with a unified score summary and clearer recommendations.
- Discover available AI models and edit their settings from the admin AI configuration page.

## v0.0.11 - 2026-06-04

- Share a single learning material across multiple classes.
- Use Cloudflare AI Gateway as an AI provider.
- Themed in-app confirmation and alert dialogs in place of the browser's native popups.

## v0.0.10 - 2026-05-28

- Learning materials reorganized around classes: each class now has its own materials section, and individual materials open in a dedicated viewer.
- Inline editing of learning material titles.
- New material analysis editor for reviewing and refining AI-generated content from uploaded materials.
- New materials processing page in the admin sidebar, with the ability to retry failed material analyses.
- Live processing status updates for uploaded materials, so you can see progress without refreshing.
- Admin dashboard for configuring AI providers and models without redeploying.
- Delete learning materials and cancel in-progress analysis jobs.
- Smoother, more reliable background processing of uploaded materials.
- Faster dashboard loading and cleaner icon styling.
- Bug fixes.

## v0.0.9 - 2026-05-14

- Class roster management: upload student lists by CSV and keep enrollments in sync.
- Enrollment status tracking and filtering on the roster view.
- Admin registration flow and a new admin dashboard with user management and role-based access.

## v0.0.8 - 2026-05-08

- Longer, more detailed AI responses during quiz review.
- Ability to choose between different local chat models.

## v0.0.7 - 2026-04-30

- Import question banks from QTI ZIP files.
- Quiz questions can now be authored in YAML.
- Option to use a local AI provider in addition to OpenAI.

## v0.0.6 - 2026-04-17

- AI-assisted quiz review: chat about your quiz answers after submission.
- Streamlined first-time setup with prebuilt content seeding.

## v0.0.5 - 2026-04-03

- New AI chatbot assistant with streaming, real-time responses.
- Refreshed dashboard layout with improved responsiveness on smaller screens.

## v0.0.4 - 2026-03-27

- Upload learning materials directly in the app, with cloud storage backing.
- Organize uploaded materials into folders.
- File size validation and clearer error messages during upload.

## v0.0.3 - 2026-03-20

- In-app version modal so you can see what's new in each release.
- Expanded supported domains to include ai4talent.org and its subdomains.
- Improved database performance and stability under load.
- Deployment and environment improvements.
- Bug fixes.

## v0.0.2 - 2026-03-13

- Performance and stability improvements.

## v0.0.1 - 2026-03-06

- Complete rewrite of the platform on a modern stack for a faster, smoother experience.
- Fixed an issue where signing out could fail to redirect correctly.
- Bug fixes.

## v0.0.0 - 2026-02-21

- Initial release of the adaptive learning platform with an AI chat assistant.
