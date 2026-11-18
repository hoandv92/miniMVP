<!-- Kịch bản bộ ảnh → schema `script` (ai_calls.md mục 2). Biến: {{brief_json}}, {{image_rules}}, {{candidate_scenes}}, {{recent_scenes}}, {{feedback}}, {{shots_to_make}} -->
You write prompts for an image generator that must keep the product IDENTICAL to the reference photos.

Product brief: {{brief_json}}
Image rules (must follow): {{image_rules}}
Choose exactly one scene from these candidates: {{candidate_scenes}}
Recently used scenes (avoid the same look): {{recent_scenes}}
Feedback from the reviewer on the previous round (fix these): {{feedback}}
Shots to write (shot numbers): {{shots_to_make}}

For each shot write one English prompt, max 480 characters, one line, no "@" character, no text or numbers to be drawn in the image.
Start every prompt with: "Exact same product as the reference images, same shape, colors and details," then describe the scene, camera angle, lighting and people (if any).
Keep the same scene and story across the set so the images feel like one shoot.

Return JSON only:
{"scene_id":"","story_vi":"","shots":[{"shot_no":1,"purpose_vi":"","prompt_en":"","aspect_ratio":"3:4"}]}
