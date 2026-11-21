function on_play(ctx, self)
  local memes = ctx:count_units({
    side = self.owner,
    tag = "meme",
    exclude_self = true
  })
  if memes >= 1 then
    ctx:give_armor(self, 2)
  end
end
