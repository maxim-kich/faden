import { clsx, type ClassValue } from "clsx";
import { merge } from "./classMerge";
export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
