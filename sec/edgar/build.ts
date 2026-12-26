import { build } from "../build";
import { count, prepare } from "./partition";

await build("sec/edgar:latest", "source.next", String(count), prepare);
