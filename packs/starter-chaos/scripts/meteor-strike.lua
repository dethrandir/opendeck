function on_play(ctx, self, target)
  if not target or not target.row then return end
  local enemySide = ctx:opponent(self.owner)
  local victims = ctx:units({ side = enemySide, row = target.row })
  for _, v in ipairs(victims) do
    ctx:damage(v, 2)
  end
  ctx:emit_vfx("meteor", { side = enemySide, row = target.row })
end
