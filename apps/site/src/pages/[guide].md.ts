import type { APIRoute, GetStaticPaths } from 'astro';
import { getGuide, guides } from '../lib/guides';
import { markdownResponse } from '../lib/text-response';

export const getStaticPaths: GetStaticPaths = () => guides.map(({ slug }) => ({ params: { guide: slug } }));

export const GET: APIRoute = ({ params }) => markdownResponse(getGuide(params.guide!).markdown);
