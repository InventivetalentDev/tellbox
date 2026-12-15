import type { APIRoute, GetStaticPaths } from 'astro';
import { docs, sectionMarkdown } from '../../lib/readme';
import { markdownResponse } from '../../lib/text-response';

export const getStaticPaths: GetStaticPaths = () => docs.map(({ slug }) => ({ params: { slug } }));

export const GET: APIRoute = ({ params }) => markdownResponse(sectionMarkdown(params.slug!));
