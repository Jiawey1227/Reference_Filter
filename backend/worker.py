"""Run synchronous model calls in a process that can be stopped mid-request."""
import multiprocessing


def _score(sender, options):
    from main import qwen_ai_score_ref_column

    def progress(value, message, done=False):
        sender.send(("progress", (value, message, done)))

    try:
        result = qwen_ai_score_ref_column(progress_callback=progress, **options)
        sender.send(("result", result))
    except Exception as exc:
        sender.send(("error", str(exc)))
    finally:
        sender.close()


def run_score(*, progress_callback, cancel_check, **options):
    if cancel_check():
        return None
    context = multiprocessing.get_context("spawn")
    receiver, sender = context.Pipe(duplex=False)
    process = context.Process(target=_score, args=(sender, options), daemon=True)
    try:
        process.start()
        sender.close()
        while not cancel_check():
            if not receiver.poll(0.05):
                continue
            try:
                kind, value = receiver.recv()
            except EOFError:
                raise RuntimeError("Scoring worker stopped unexpectedly") from None
            if kind == "result":
                return value
            if kind == "error":
                raise RuntimeError(value)
            progress_callback(*value)
        return None
    finally:
        sender.close()
        receiver.close()
        if process.pid is not None:
            if process.is_alive():
                process.kill()
            process.join()
            process.close()
