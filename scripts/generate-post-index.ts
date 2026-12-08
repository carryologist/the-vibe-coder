import fs from "node:fs";
import path from "node:path";
import { getAllPosts } from "../src/lib/posts";
import { postCardData } from "../src/lib/post-card-data";

// Only public, published card fields belong in this index. Article bodies and
// editorial metadata stay out of the homepage's runtime data path.
const posts = getAllPosts().map(postCardData);
const output = path.join(process.cwd(), "content", "post-index.json");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(posts));
console.log(`[post-index] Generated ${posts.length} public post cards`);
