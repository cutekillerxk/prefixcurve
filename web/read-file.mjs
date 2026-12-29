// Windows WebKit can intermittently reject the same unmodified, whole-second
// ZIP extraction with NotFoundError. Retry only that read, never parsing.
export async function readSelected(file, current = () => true) {
  let deadline;
  for (let attempt = 1; ; attempt++) {
    try {
      return await file.arrayBuffer();
    } catch (error) {
      // A cold native read may take seconds. Bound retries after that first error.
      deadline ??= performance.now() + 500;
      if (error?.name !== 'NotFoundError' || file.lastModified % 1000 !== 0 ||
          attempt >= 16 || !current() || performance.now() + 5 >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 5));
      if (!current() || performance.now() >= deadline) throw error;
    }
  }
}
