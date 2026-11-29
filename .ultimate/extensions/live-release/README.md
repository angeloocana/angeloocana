Adds one release receipt to @ultimate's conversation for each new landing on master.

The receipt verifies the commit is on GitHub's master, checks Workers Builds, then asks both public home pages for the exact commit stamped by the build. A build can pass while production still serves an older or newer commit. The receipt retries for up to 15 minutes and survives a host restart. It does not push, deploy, or use Cloudflare's account APIs.
