function on_play(ctx, self, target)
  if not target then return end
  local memes = ctx:count_units({ side = self.owner, tag = "meme" })
  local dmg = (memes >= 2) and 3 or 1
  ctx:damage(target, dmg)
  ctx:emit_vfx("hit_slash", { targetId = target.instanceId })
end
